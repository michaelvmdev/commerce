import { Inject, Injectable } from '@nestjs/common';
import { ConcurrencyConflictError, type IdGenerator } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  DEFAULT_PRICE_LIST,
  isCurrentPrice,
} from '../../../catalog/infrastructure/persistence/catalog-persistence';
import { type MarketingTopic, PREFERENCE_TOPICS, type PreferenceTopic } from '../../domain/audience';
import { type CampaignStatus, MarketingCampaign, templateCodeOf } from '../../domain/campaign';
import { type FlowStep, type FlowTrigger, MarketingFlow } from '../../domain/flow';
import { couponExpiry, MAX_ALERTS_PER_EMAIL } from '../../domain/requests';
import {
  type ActiveFlow,
  type AlertKind,
  type AlertSubscription,
  type AlertSubscriptions,
  type Audience,
  type CampaignDetail,
  type CampaignFilter,
  type CampaignRecipient,
  type CampaignRepository,
  type CampaignRuntime,
  type CampaignSummary,
  type CartLineSummary,
  type DueAlert,
  type DueEnrollment,
  type EnrollmentPatch,
  type FlowCoupons,
  type FlowDetail,
  type FlowRepository,
  type FlowRuntime,
  type FlowSummary,
  type IssuedCoupon,
  type MarketingQueries,
  type MarketingReferences,
  type MarketingSettings,
  type MarketingSettingsStore,
  type PreferencesView,
  type PreferenceStore,
  type PromotionCheck,
  type RecipientProfile,
  type SendingCampaign,
  type SendStats,
  type SubscribeOutcome,
  type VariantOffer,
} from '../../application/ports';

type Db = PrismaService | Prisma.TransactionClient;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** Ventana de los disparadores: lo que pasó hace más de 7 días ya no inscribe. */
const TRIGGER_WINDOW_MS = 7 * DAY_MS;

/** Último hecho de `marketing_email` del cliente `c` es otorgado. */
const CONSENT_GRANTED = Prisma.sql`(
  SELECT k.action FROM consents k
  WHERE k.customer_id = c.id AND k.purpose = 'marketing_email'
  ORDER BY k.occurred_at DESC, k.id DESC LIMIT 1) = 'granted'`;

function segmentFilter(segmentId: string | null): Prisma.Sql {
  if (segmentId === null) return Prisma.sql`TRUE`;
  return Prisma.sql`EXISTS (
    SELECT 1 FROM segment_memberships m JOIN segments s ON s.id = m.segment_id AND s.is_active
    WHERE m.segment_id = ${segmentId}::uuid AND m.customer_id = c.id)`;
}

/** Tema habilitado: sin preferencia guardada cuenta como habilitado. */
function topicEnabled(topic: string): Prisma.Sql {
  return Prisma.sql`COALESCE((
    SELECT p.enabled FROM notification_preferences p
    WHERE p.customer_id = c.id AND p.channel = 'email' AND p.topic = ${topic}), TRUE)`;
}

const NOT_SUPPRESSED = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM suppression_list x WHERE x.channel = 'email' AND x.address = lower(c.email))`;

/** Quiénes recibirían hoy una campaña: cuenta activa, consentimiento, tema, segmento y sin supresión. */
function audienceSql(segmentId: string | null, topic: MarketingTopic): Prisma.Sql {
  return Prisma.sql`SELECT c.id, c.email FROM customers c
    WHERE c.status = 'active' AND ${CONSENT_GRANTED} AND ${topicEnabled(topic)} AND ${NOT_SUPPRESSED}
      AND ${segmentFilter(segmentId)}`;
}

// ─── Ajustes ──────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaMarketingSettings implements MarketingSettingsStore {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<MarketingSettings> {
    const row = await this.prisma.marketingSettings.upsert({
      where: { id: 1 },
      create: { id: 1 },
      update: {},
    });
    return { weeklyCap: row.weeklyCap, version: row.version, updatedAt: row.updatedAt };
  }

  async save(weeklyCap: number, expectedVersion: number, staffId: string): Promise<boolean> {
    const updated = await this.prisma.marketingSettings.updateMany({
      where: { id: 1, version: expectedVersion },
      data: { weeklyCap, version: { increment: 1 }, updatedByStaff: staffId },
    });
    return updated.count === 1;
  }
}

// ─── Flujos ───────────────────────────────────────────────────────────────────

const FLOW_INCLUDE = {
  steps: { orderBy: { position: 'asc' }, include: { template: { select: { code: true } } } },
} as const satisfies Prisma.MarketingFlowInclude;

type FlowRow = Prisma.MarketingFlowGetPayload<{ include: typeof FLOW_INCLUDE }>;

function stepsOf(row: FlowRow): FlowStep[] {
  return row.steps.map((step) => ({
    position: step.position,
    delayMinutes: step.delayMinutes,
    templateCode: step.template.code,
    couponPromotionId: step.couponPromotionId,
    couponValidDays: step.couponValidDays,
  }));
}

function flowOf(row: FlowRow): MarketingFlow {
  return MarketingFlow.restore({
    id: row.id,
    code: row.code,
    trigger: row.trigger as FlowTrigger,
    name: row.name,
    priority: row.priority,
    topic: row.topic as MarketingTopic,
    segmentId: row.segmentId,
    inactivityDays: row.inactivityDays,
    steps: stepsOf(row),
    isActive: row.isActive,
    activatedAt: row.activatedAt,
    version: row.version,
  });
}

async function stepRows(db: Db, flowId: string, steps: readonly FlowStep[]) {
  const templates = await db.notificationTemplate.findMany({
    where: { code: { in: steps.map((s) => s.templateCode) } },
    select: { id: true, code: true },
  });
  const idOf = new Map(templates.map((t) => [t.code, t.id]));
  return steps.map((step) => ({
    flowId,
    position: step.position,
    delayMinutes: step.delayMinutes,
    templateId: idOf.get(step.templateCode)!,
    couponPromotionId: step.couponPromotionId,
    couponValidDays: step.couponValidDays,
  }));
}

@Injectable()
export class PrismaFlowRepository implements FlowRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<MarketingFlow | null> {
    const row = await this.prisma.marketingFlow.findUnique({ where: { id }, include: FLOW_INCLUDE });
    return row === null ? null : flowOf(row);
  }

  async create(flow: MarketingFlow): Promise<boolean> {
    const s = flow.snapshot;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.marketingFlow.create({
          data: {
            id: s.id,
            code: s.code,
            name: s.name,
            trigger: s.trigger,
            priority: s.priority,
            topic: s.topic,
            segmentId: s.segmentId,
            inactivityDays: s.inactivityDays,
            isActive: s.isActive,
            activatedAt: s.activatedAt,
            version: s.version,
          },
        });
        await tx.marketingFlowStep.createMany({ data: await stepRows(tx, s.id, s.steps) });
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async save(flow: MarketingFlow, expectedVersion: number): Promise<void> {
    const s = flow.snapshot;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.marketingFlow.updateMany({
        where: { id: s.id, version: expectedVersion },
        data: {
          name: s.name,
          priority: s.priority,
          topic: s.topic,
          segmentId: s.segmentId,
          inactivityDays: s.inactivityDays,
          isActive: s.isActive,
          activatedAt: s.activatedAt,
          version: s.version,
        },
      });
      if (updated.count !== 1) throw new ConcurrencyConflictError('MarketingFlow', s.id);
      await tx.marketingFlowStep.deleteMany({ where: { flowId: s.id } });
      await tx.marketingFlowStep.createMany({ data: await stepRows(tx, s.id, s.steps) });
    });
  }
}

// ─── Campañas ─────────────────────────────────────────────────────────────────

const CAMPAIGN_INCLUDE = {
  template: { include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } },
  templateVersion: true,
} as const satisfies Prisma.MarketingCampaignInclude;

type CampaignRow = Prisma.MarketingCampaignGetPayload<{ include: typeof CAMPAIGN_INCLUDE }>;

function contentOf(row: CampaignRow) {
  const version = row.templateVersion ?? row.template?.versions[0] ?? null;
  return {
    subject: version?.subject ?? '',
    bodyHtml: version?.bodyHtml ?? '',
    bodyText: version?.bodyText ?? '',
  };
}

function campaignOf(row: CampaignRow): MarketingCampaign {
  return MarketingCampaign.restore({
    id: row.id,
    code: row.code,
    name: row.name,
    topic: row.topic as MarketingTopic,
    segmentId: row.segmentId,
    content: contentOf(row),
    status: row.status as CampaignStatus,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    sentAt: row.sentAt,
    cancelledAt: row.cancelledAt,
    version: row.version,
  });
}

@Injectable()
export class PrismaCampaignRepository implements CampaignRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async findById(id: string): Promise<MarketingCampaign | null> {
    const row = await this.prisma.marketingCampaign.findUnique({ where: { id }, include: CAMPAIGN_INCLUDE });
    return row === null ? null : campaignOf(row);
  }

  async create(campaign: MarketingCampaign, staffId: string): Promise<boolean> {
    const s = campaign.snapshot;
    try {
      await this.prisma.$transaction(async (tx) => {
        const templateId = this.ids.next();
        const versionId = this.ids.next();
        await tx.notificationTemplate.create({
          data: {
            id: templateId,
            code: templateCodeOf(s.code),
            name: `Campaña: ${s.name}`.slice(0, 160),
            channel: 'email',
            category: 'marketing',
            description: 'Contenido de una campaña de marketing (se edita desde la campaña)',
            activeVersionNumber: 1,
          },
        });
        await tx.notificationTemplateVersion.create({
          data: { id: versionId, templateId, versionNumber: 1, ...s.content, createdByStaffId: staffId },
        });
        await tx.marketingCampaign.create({
          data: {
            id: s.id,
            code: s.code,
            name: s.name,
            channel: 'email',
            topic: s.topic,
            segmentId: s.segmentId,
            templateId,
            templateVersionId: versionId,
            status: 'draft',
            version: s.version,
            createdByStaffId: staffId,
          },
        });
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async save(campaign: MarketingCampaign, expectedVersion: number, staffId: string): Promise<void> {
    const s = campaign.snapshot;
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.marketingCampaign.findUnique({
        where: { id: s.id },
        select: { templateId: true, templateVersionId: true },
      });
      if (current === null) throw new ConcurrencyConflictError('MarketingCampaign', s.id);
      let templateVersionId = current.templateVersionId;
      if (campaign.contentChanged && current.templateId !== null) {
        const last = await tx.notificationTemplateVersion.aggregate({
          where: { templateId: current.templateId },
          _max: { versionNumber: true },
        });
        const versionNumber = (last._max.versionNumber ?? 0) + 1;
        templateVersionId = this.ids.next();
        await tx.notificationTemplateVersion.create({
          data: {
            id: templateVersionId,
            templateId: current.templateId,
            versionNumber,
            ...s.content,
            createdByStaffId: staffId,
          },
        });
        await tx.notificationTemplate.update({
          where: { id: current.templateId },
          data: { activeVersionNumber: versionNumber, name: `Campaña: ${s.name}`.slice(0, 160) },
        });
      }
      const updated = await tx.marketingCampaign.updateMany({
        where: { id: s.id, version: expectedVersion },
        data: {
          name: s.name,
          topic: s.topic,
          segmentId: s.segmentId,
          templateVersionId,
          status: s.status,
          scheduledAt: s.scheduledAt,
          cancelledAt: s.cancelledAt,
          version: s.version,
        },
      });
      if (updated.count !== 1) throw new ConcurrencyConflictError('MarketingCampaign', s.id);
    });
  }
}

// ─── Referencias ──────────────────────────────────────────────────────────────

@Injectable()
export class PrismaMarketingReferences implements MarketingReferences {
  constructor(private readonly prisma: PrismaService) {}

  async templateCategories(codes: readonly string[]): Promise<Map<string, 'transactional' | 'marketing'>> {
    const rows = await this.prisma.notificationTemplate.findMany({
      where: { code: { in: [...codes] }, channel: 'email' },
      select: { code: true, category: true },
    });
    return new Map(rows.map((row) => [row.code, row.category]));
  }

  async checkPromotion(id: string): Promise<PromotionCheck> {
    const row = await this.prisma.promotion.findUnique({
      where: { id },
      select: { trigger: true, managedBy: true },
    });
    if (row === null) return 'not_found';
    if (row.managedBy !== null) return 'managed';
    if (row.trigger !== 'coupon') return 'not_coupon';
    return 'ok';
  }

  async segmentExists(id: string): Promise<boolean> {
    return (await this.prisma.segment.count({ where: { id } })) === 1;
  }
}

// ─── Ejecución de los flujos ──────────────────────────────────────────────────

interface Candidate {
  readonly customer_id: string;
  readonly email: string;
  readonly context_type: string;
  readonly context_id: string;
  readonly anchor: Date;
}

@Injectable()
export class PrismaFlowRuntime implements FlowRuntime {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async activeFlows(): Promise<ActiveFlow[]> {
    const rows = await this.prisma.marketingFlow.findMany({
      where: { isActive: true, activatedAt: { not: null } },
      include: { steps: { orderBy: { position: 'asc' }, take: 1, select: { delayMinutes: true } } },
      orderBy: [{ priority: 'desc' }, { code: 'asc' }],
    });
    return rows
      .filter((row) => row.steps.length > 0)
      .map((row) => ({
        id: row.id,
        code: row.code,
        trigger: row.trigger as FlowTrigger,
        segmentId: row.segmentId,
        inactivityDays: row.inactivityDays,
        activatedAt: row.activatedAt!,
        firstDelayMinutes: row.steps[0]!.delayMinutes,
      }));
  }

  async enroll(flow: ActiveFlow, now: Date, limit: number): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      // Dos corridas a la vez no inscriben dos veces (además del índice único por contexto).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`marketing_flow:${flow.id}`}))`;
      const candidates = await tx.$queryRaw<Candidate[]>(this.candidatesSql(flow, now, limit));
      if (candidates.length === 0) return 0;
      const created = await tx.marketingFlowEnrollment.createMany({
        data: candidates.map((row) => ({
          id: this.ids.next(),
          flowId: flow.id,
          customerId: row.customer_id,
          email: row.email.toLowerCase(),
          contextType: row.context_type,
          contextId: row.context_id,
          currentStep: 0,
          nextRunAt: new Date(
            Math.max(row.anchor.getTime() + flow.firstDelayMinutes * MINUTE_MS, now.getTime()),
          ),
          status: 'active',
          enrolledAt: now,
        })),
        skipDuplicates: true,
      });
      return created.count;
    });
  }

  private candidatesSql(flow: ActiveFlow, now: Date, limit: number): Prisma.Sql {
    const since = new Date(Math.max(flow.activatedAt.getTime(), now.getTime() - TRIGGER_WINDOW_MS));
    const base = Prisma.sql`c.status = 'active' AND ${CONSENT_GRANTED} AND ${segmentFilter(flow.segmentId)}`;
    const notEnrolled = (type: string, idSql: Prisma.Sql) => Prisma.sql`NOT EXISTS (
      SELECT 1 FROM marketing_flow_enrollments e
      WHERE e.flow_id = ${flow.id}::uuid AND e.context_type = ${type} AND e.context_id = ${idSql})`;
    switch (flow.trigger) {
      case 'welcome':
        return Prisma.sql`
          SELECT c.id AS customer_id, c.email, 'customer' AS context_type, c.id AS context_id, g.occurred_at AS anchor
          FROM customers c
          JOIN LATERAL (
            SELECT k.occurred_at FROM consents k
            WHERE k.customer_id = c.id AND k.purpose = 'marketing_email' AND k.action = 'granted'
            ORDER BY k.occurred_at DESC LIMIT 1) g ON TRUE
          WHERE ${base} AND g.occurred_at >= ${since} AND ${notEnrolled('customer', Prisma.sql`c.id`)}
          ORDER BY g.occurred_at LIMIT ${limit}`;
      case 'cart_abandoned': {
        const idleBefore = new Date(now.getTime() - flow.firstDelayMinutes * MINUTE_MS);
        return Prisma.sql`
          SELECT c.id AS customer_id, c.email, 'cart' AS context_type, t.id AS context_id, t.last_activity_at AS anchor
          FROM carts t JOIN customers c ON c.id = t.customer_id
          WHERE t.status = 'active' AND t.last_activity_at <= ${idleBefore}
            AND t.last_activity_at >= ${new Date(Math.max(since.getTime(), now.getTime() - TRIGGER_WINDOW_MS))}
            AND EXISTS (SELECT 1 FROM cart_lines l WHERE l.cart_id = t.id AND NOT l.saved_for_later AND NOT l.is_gift)
            AND ${base} AND ${notEnrolled('cart', Prisma.sql`t.id`)}
          ORDER BY t.last_activity_at LIMIT ${limit}`;
      }
      case 'win_back': {
        const lapsedBefore = new Date(now.getTime() - (flow.inactivityDays ?? 90) * DAY_MS);
        return Prisma.sql`
          SELECT c.id AS customer_id, c.email, 'last_order' AS context_type, o.id AS context_id,
                 ${now}::timestamptz AS anchor
          FROM customers c
          JOIN LATERAL (
            SELECT o.id, o.paid_at FROM orders o
            WHERE o.customer_id = c.id AND o.paid_at IS NOT NULL AND o.status <> 'cancelled'
            ORDER BY o.paid_at DESC LIMIT 1) o ON TRUE
          WHERE ${base} AND o.paid_at <= ${lapsedBefore} AND ${notEnrolled('last_order', Prisma.sql`o.id`)}
          ORDER BY o.paid_at DESC LIMIT ${limit}`;
      }
      case 'post_purchase':
        return Prisma.sql`
          SELECT c.id AS customer_id, c.email, 'order' AS context_type, o.id AS context_id, d.delivered_at AS anchor
          FROM orders o JOIN customers c ON c.id = o.customer_id
          JOIN LATERAL (
            SELECT max(s.delivered_at) AS delivered_at FROM order_shipments s WHERE s.order_id = o.id) d ON TRUE
          WHERE o.status IN ('confirmed', 'completed') AND o.fulfillment_status = 'delivered'
            AND d.delivered_at >= ${since} AND ${base} AND ${notEnrolled('order', Prisma.sql`o.id`)}
          ORDER BY d.delivered_at LIMIT ${limit}`;
    }
  }

  async due(now: Date, limit: number, leaseUntil: Date): Promise<DueEnrollment[]> {
    const leased = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE marketing_flow_enrollments SET next_run_at = ${leaseUntil}
      WHERE id IN (
        SELECT e.id FROM marketing_flow_enrollments e JOIN marketing_flows f ON f.id = e.flow_id
        WHERE e.status = 'active' AND e.next_run_at <= ${now}
        ORDER BY f.priority DESC, e.next_run_at LIMIT ${limit}
        FOR UPDATE OF e SKIP LOCKED)
      RETURNING id`;
    if (leased.length === 0) return [];
    const rows = await this.prisma.marketingFlowEnrollment.findMany({
      where: { id: { in: leased.map((row) => row.id) } },
      include: { flow: { include: FLOW_INCLUDE } },
    });
    return rows
      .sort((a, b) => b.flow.priority - a.flow.priority || a.enrolledAt.getTime() - b.enrolledAt.getTime())
      .map((row) => ({
        id: row.id,
        flowId: row.flowId,
        flowCode: row.flow.code,
        trigger: row.flow.trigger as FlowTrigger,
        flowActive: row.flow.isActive,
        topic: row.flow.topic as MarketingTopic,
        customerId: row.customerId,
        email: row.email,
        contextType: row.contextType,
        contextId: row.contextId,
        currentStep: row.currentStep,
        enrolledAt: row.enrolledAt,
        steps: stepsOf(row.flow),
      }));
  }

  async exitFacts(enrollment: DueEnrollment) {
    const purchased =
      enrollment.customerId === null
        ? 0
        : await this.prisma.order.count({
            where: {
              customerId: enrollment.customerId,
              paidAt: { gt: enrollment.enrolledAt },
              status: { not: 'cancelled' },
            },
          });
    let cartOpen = true;
    if (enrollment.contextType === 'cart' && enrollment.contextId !== null) {
      cartOpen =
        (await this.prisma.cart.count({
          where: {
            id: enrollment.contextId,
            status: 'active',
            lines: { some: { savedForLater: false, isGift: false } },
          },
        })) === 1;
    }
    return { purchasedSinceEnrollment: purchased > 0, cartOpen };
  }

  async advance(enrollmentId: string, patch: EnrollmentPatch): Promise<void> {
    const where = { id: enrollmentId, status: 'active' as const };
    switch (patch.kind) {
      case 'advanced':
        await this.prisma.marketingFlowEnrollment.updateMany({
          where,
          data: { currentStep: patch.currentStep, nextRunAt: patch.nextRunAt },
        });
        return;
      case 'postponed':
        await this.prisma.marketingFlowEnrollment.updateMany({ where, data: { nextRunAt: patch.nextRunAt } });
        return;
      case 'completed':
        await this.prisma.marketingFlowEnrollment.updateMany({
          where,
          data: {
            currentStep: patch.currentStep,
            status: 'completed',
            nextRunAt: null,
            completedAt: patch.at,
          },
        });
        return;
      case 'exited':
        await this.prisma.marketingFlowEnrollment.updateMany({
          where,
          data: { status: 'exited', exitReason: patch.reason, nextRunAt: null, completedAt: patch.at },
        });
    }
  }

  async cartLines(cartId: string): Promise<CartLineSummary[]> {
    const lines = await this.prisma.cartLine.findMany({
      where: { cartId, savedForLater: false, isGift: false },
      include: { variant: { select: { title: true, product: { select: { title: true } } } } },
      orderBy: { addedAt: 'asc' },
      take: 20,
    });
    return lines.map((line) => ({
      title: line.variant.product.title,
      details: line.variant.title ?? '',
      quantity: line.quantity,
    }));
  }

  async orderNumber(orderId: string): Promise<string | null> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { number: true } });
    return order === null ? null : `#${order.number}`;
  }
}

// ─── Público ──────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaAudience implements Audience {
  constructor(private readonly prisma: PrismaService) {}

  async recipient(customerId: string, topic: MarketingTopic, now: Date): Promise<RecipientProfile | null> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        email: string;
        first_name: string;
        status: string;
        consent: boolean;
        topic_enabled: boolean;
        suppressed: boolean;
        sent: number;
      }[]
    >`
      SELECT c.id, c.email, c.first_name, c.status::text AS status,
        COALESCE(${CONSENT_GRANTED}, FALSE) AS consent,
        ${topicEnabled(topic)} AS topic_enabled,
        NOT ${NOT_SUPPRESSED} AS suppressed,
        (SELECT count(*)::int FROM notification_log n
          WHERE n.category = 'marketing' AND n.sent_at > ${new Date(now.getTime() - 7 * DAY_MS)}
            AND (n.customer_id = c.id OR n.recipient = lower(c.email))) AS sent
      FROM customers c WHERE c.id = ${customerId}::uuid AND c.anonymized_at IS NULL`;
    const row = rows[0];
    if (row === undefined) return null;
    return {
      customerId: row.id,
      email: row.email,
      firstName: row.first_name,
      facts: {
        customerActive: row.status === 'active',
        marketingConsent: row.consent,
        topicEnabled: row.topic_enabled,
        suppressed: row.suppressed,
        marketingSentLast7Days: row.sent,
      },
    };
  }
}

// ─── Cupones de los pasos ─────────────────────────────────────────────────────

@Injectable()
export class PrismaFlowCoupons implements FlowCoupons {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async issue(input: {
    promotionId: string;
    customerId: string;
    code: string;
    validDays: number;
    now: Date;
  }): Promise<IssuedCoupon | null> {
    return this.prisma.$transaction(async (tx) => {
      const promotion = await tx.promotion.findUnique({
        where: { id: input.promotionId },
        select: {
          status: true,
          trigger: true,
          managedBy: true,
          startsAt: true,
          endsAt: true,
          publicName: true,
        },
      });
      if (
        promotion === null ||
        promotion.status !== 'active' ||
        promotion.trigger !== 'coupon' ||
        promotion.managedBy !== null ||
        promotion.startsAt > input.now ||
        (promotion.endsAt !== null && promotion.endsAt <= input.now)
      ) {
        return null;
      }
      const existing = await tx.couponCode.findUnique({
        where: { code: input.code },
        select: { customerId: true, expiresAt: true, coupon: { select: { promotionId: true } } },
      });
      if (existing !== null) {
        if (existing.customerId !== input.customerId || existing.coupon.promotionId !== input.promotionId)
          return null;
        return {
          code: input.code,
          description: promotion.publicName,
          expiresAt: existing.expiresAt ?? couponExpiry(input.now, input.validDays, promotion.endsAt),
        };
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`flow_coupons:${input.promotionId}`}))`;
      let coupon = await tx.coupon.findFirst({
        where: { promotionId: input.promotionId, kind: 'customer_bound', name: 'Flujos de marketing' },
        select: { id: true },
      });
      if (coupon === null) {
        coupon = await tx.coupon.create({
          data: {
            id: this.ids.next(),
            promotionId: input.promotionId,
            kind: 'customer_bound',
            name: 'Flujos de marketing',
            usageLimitPerCode: 1,
          },
          select: { id: true },
        });
      }
      const expiresAt = couponExpiry(input.now, input.validDays, promotion.endsAt);
      await tx.couponCode.create({
        data: {
          id: this.ids.next(),
          couponId: coupon.id,
          code: input.code,
          customerId: input.customerId,
          expiresAt,
        },
      });
      return { code: input.code, description: promotion.publicName, expiresAt };
    });
  }
}

// ─── Campañas en envío ────────────────────────────────────────────────────────

@Injectable()
export class PrismaCampaignRuntime implements CampaignRuntime {
  constructor(private readonly prisma: PrismaService) {}

  async startDue(now: Date): Promise<number> {
    const due = await this.prisma.marketingCampaign.findMany({
      where: { status: 'scheduled', scheduledAt: { lte: now } },
      select: { id: true },
      orderBy: { scheduledAt: 'asc' },
      take: 10,
    });
    let started = 0;
    for (const { id } of due) {
      const ok = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ segment_id: string | null; topic: string; status: string }[]>`
          SELECT segment_id, topic, status::text AS status FROM marketing_campaigns WHERE id = ${id}::uuid FOR UPDATE`;
        const campaign = locked[0];
        if (campaign === undefined || campaign.status !== 'scheduled') return false;
        const inserted = await tx.$executeRaw`
          INSERT INTO marketing_campaign_recipients (campaign_id, customer_id, email)
          SELECT ${id}::uuid, a.id, lower(a.email)
          FROM (${audienceSql(campaign.segment_id, campaign.topic as MarketingTopic)}) a
          ON CONFLICT DO NOTHING`;
        await tx.marketingCampaign.update({
          where: { id },
          data: { status: 'sending', startedAt: now, recipientsCount: inserted, version: { increment: 1 } },
        });
        return true;
      });
      if (ok) started += 1;
    }
    return started;
  }

  async sending(): Promise<SendingCampaign[]> {
    const rows = await this.prisma.marketingCampaign.findMany({
      where: { status: 'sending' },
      select: { id: true, code: true, topic: true },
      orderBy: { startedAt: 'asc' },
    });
    return rows.map((row) => ({ id: row.id, code: row.code, topic: row.topic as MarketingTopic }));
  }

  async pending(campaignId: string, limit: number): Promise<CampaignRecipient[]> {
    return this.prisma.marketingCampaignRecipient.findMany({
      where: { campaignId, status: 'pending' },
      select: { customerId: true, email: true },
      orderBy: { customerId: 'asc' },
      take: limit,
    });
  }

  async mark(
    campaignId: string,
    customerId: string,
    outcome: { status: 'sent' | 'skipped'; reason: string | null; logId: string | null },
    now: Date,
  ): Promise<void> {
    await this.prisma.marketingCampaignRecipient.updateMany({
      where: { campaignId, customerId, status: 'pending' },
      data: {
        status: outcome.status,
        skipReason: outcome.reason,
        notificationLogId: outcome.logId,
        processedAt: now,
      },
    });
  }

  async finishIfDone(campaignId: string, now: Date): Promise<boolean> {
    const pending = await this.prisma.marketingCampaignRecipient.count({
      where: { campaignId, status: 'pending' },
    });
    if (pending > 0) return false;
    const updated = await this.prisma.marketingCampaign.updateMany({
      where: { id: campaignId, status: 'sending' },
      data: { status: 'sent', sentAt: now, version: { increment: 1 } },
    });
    return updated.count === 1;
  }
}

// ─── Preferencias y baja ──────────────────────────────────────────────────────

@Injectable()
export class PrismaPreferenceStore implements PreferenceStore {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async get(customerId: string): Promise<PreferencesView | null> {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, anonymizedAt: null },
      select: { id: true },
    });
    if (customer === null) return null;
    const [consent, preferences] = await Promise.all([
      this.prisma.consent.findFirst({
        where: { customerId, purpose: 'marketing_email' },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        select: { action: true, occurredAt: true },
      }),
      this.prisma.notificationPreference.findMany({ where: { customerId, channel: 'email' } }),
    ]);
    const stored = new Map(preferences.map((row) => [row.topic, row.enabled]));
    const topics = Object.fromEntries(
      PREFERENCE_TOPICS.map((topic) => [topic, stored.get(topic) ?? true]),
    ) as Record<PreferenceTopic, boolean>;
    return {
      marketingConsent: consent?.action === 'granted',
      consentUpdatedAt: consent?.occurredAt ?? null,
      topics,
    };
  }

  async setTopics(customerId: string, topics: Partial<Record<PreferenceTopic, boolean>>): Promise<void> {
    await this.prisma.$transaction(
      Object.entries(topics).map(([topic, enabled]) =>
        this.prisma.notificationPreference.upsert({
          where: { customerId_channel_topic: { customerId, channel: 'email', topic } },
          create: { customerId, channel: 'email', topic, enabled: enabled === true },
          update: { enabled: enabled === true },
        }),
      ),
    );
  }

  async unsubscribe(
    customerId: string,
    now: Date,
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<{ email: string; alreadyUnsubscribed: boolean } | null> {
    return this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId, anonymizedAt: null },
        select: { id: true, email: true },
      });
      if (customer === null) return null;
      const last = await tx.consent.findFirst({
        where: { customerId, purpose: 'marketing_email' },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        select: { action: true },
      });
      const alreadyUnsubscribed = last?.action !== 'granted';
      if (!alreadyUnsubscribed) {
        await tx.consent.create({
          data: {
            id: this.ids.next(),
            customerId,
            email: customer.email.toLowerCase(),
            purpose: 'marketing_email',
            action: 'revoked',
            channel: 'unsubscribe_link',
            ip: meta.ip,
            userAgent: meta.userAgent,
            occurredAt: now,
          },
        });
      }
      await tx.marketingFlowEnrollment.updateMany({
        where: { customerId, status: 'active' },
        data: { status: 'exited', exitReason: 'no_consent', nextRunAt: null, completedAt: now },
      });
      return { email: customer.email, alreadyUnsubscribed };
    });
  }

  async subscription(customerId: string): Promise<{ email: string; subscribed: boolean } | null> {
    const rows = await this.prisma.$queryRaw<{ email: string; ok: boolean | null }[]>`
      SELECT c.email, (c.status = 'active' AND (${CONSENT_GRANTED}) AND ${NOT_SUPPRESSED}) AS ok
      FROM customers c WHERE c.id = ${customerId}::uuid AND c.anonymized_at IS NULL`;
    const row = rows[0];
    return row === undefined ? null : { email: row.email, subscribed: row.ok === true };
  }
}

// ─── Volvió a stock / bajó de precio ──────────────────────────────────────────

const OFFER_INCLUDE = {
  product: {
    select: { title: true, slug: true, publicationStatus: true, erpStatus: true, isSellable: true },
  },
  prices: { where: { priceListCode: DEFAULT_PRICE_LIST } },
  availability: true,
} as const satisfies Prisma.VariantInclude;

type OfferRow = Prisma.VariantGetPayload<{ include: typeof OFFER_INCLUDE }>;

function offerOf(row: OfferRow, now: Date): VariantOffer {
  const price = row.prices.find((candidate) => isCurrentPrice(candidate, now)) ?? null;
  const sellable =
    row.product.erpStatus === 'active' &&
    row.product.isSellable &&
    row.erpStatus === 'active' &&
    row.isSellable;
  const inStock =
    row.availability === null || row.availability.availableQuantity > 0 || row.availability.allowBackorder;
  return {
    variantId: row.id,
    productTitle: row.product.title,
    details: row.title ?? '',
    slug: row.product.slug,
    priceCents: price === null ? null : Number(price.priceCents),
    purchasable: sellable && price !== null && inStock,
  };
}

/** Variante visible en la tienda (ficha publicada, variante activa en el ERP). */
const VISIBLE_VARIANT = {
  erpStatus: 'active',
  product: { publicationStatus: 'published', erpStatus: 'active' },
} as const satisfies Prisma.VariantWhereInput;

/** Las condiciones de «a la venta» en SQL (`v`, `p`, `vp`, `va`), para filtrar antes de cargar. */
const OFFER_JOINS = Prisma.sql`
  JOIN variants v ON v.id = s.variant_id
  JOIN products p ON p.id = v.product_id
  JOIN LATERAL (
    SELECT price_cents FROM variant_prices
    WHERE variant_id = v.id AND price_list_code = ${DEFAULT_PRICE_LIST}
      AND (valid_from IS NULL OR valid_from <= now()) AND (valid_to IS NULL OR valid_to > now())
    ORDER BY valid_from DESC NULLS LAST LIMIT 1) vp ON TRUE
  LEFT JOIN variant_availability va ON va.variant_id = v.id`;

const SELLABLE = Prisma.sql`p.publication_status = 'published' AND p.erp_status = 'active' AND p.is_sellable
  AND v.erp_status = 'active' AND v.is_sellable`;

@Injectable()
export class PrismaAlertSubscriptions implements AlertSubscriptions {
  constructor(private readonly prisma: PrismaService) {}

  async variantOffer(variantId: string): Promise<VariantOffer | null> {
    const row = await this.prisma.variant.findFirst({
      where: { id: variantId, ...VISIBLE_VARIANT },
      include: OFFER_INCLUDE,
    });
    return row === null ? null : offerOf(row, new Date());
  }

  async customerEmail(customerId: string): Promise<string | null> {
    const row = await this.prisma.customer.findFirst({
      where: { id: customerId, status: 'active', anonymizedAt: null },
      select: { email: true },
    });
    return row?.email.toLowerCase() ?? null;
  }

  async subscribe(input: {
    id: string;
    kind: AlertKind;
    variantId: string;
    customerId: string | null;
    email: string;
    priceAtSubscriptionCents: number | null;
    thresholdCents: number | null;
    now: Date;
  }): Promise<SubscribeOutcome> {
    const key = { variantId_email: { variantId: input.variantId, email: input.email } };
    if (input.kind === 'back_in_stock') {
      const existing = await this.prisma.backInStockSubscription.findUnique({ where: key });
      if (existing !== null && existing.notifiedAt === null) return 'exists';
      const pending = await this.prisma.backInStockSubscription.count({
        where: { email: input.email, notifiedAt: null },
      });
      if (pending >= MAX_ALERTS_PER_EMAIL) return 'limit';
      if (existing !== null) {
        await this.prisma.backInStockSubscription.update({
          where: key,
          data: {
            notifiedAt: null,
            createdAt: input.now,
            customerId: input.customerId ?? existing.customerId,
          },
        });
        return 'created';
      }
      try {
        await this.prisma.backInStockSubscription.create({
          data: {
            id: input.id,
            variantId: input.variantId,
            customerId: input.customerId,
            email: input.email,
            createdAt: input.now,
          },
        });
        return 'created';
      } catch (error) {
        if (isUniqueViolation(error)) return 'exists';
        throw error;
      }
    }
    const existing = await this.prisma.priceDropSubscription.findUnique({ where: key });
    const pending = await this.prisma.priceDropSubscription.count({
      where: { email: input.email, notifiedAt: null },
    });
    if (existing === null && pending >= MAX_ALERTS_PER_EMAIL) return 'limit';
    const data = {
      thresholdCents: input.thresholdCents === null ? null : BigInt(input.thresholdCents),
      priceAtSubscriptionCents: BigInt(input.priceAtSubscriptionCents ?? 0),
      notifiedAt: null,
      createdAt: input.now,
    };
    if (existing !== null) {
      await this.prisma.priceDropSubscription.update({
        where: key,
        data: { ...data, customerId: input.customerId ?? existing.customerId },
      });
      return existing.notifiedAt === null ? 'exists' : 'created';
    }
    try {
      await this.prisma.priceDropSubscription.create({
        data: {
          id: input.id,
          variantId: input.variantId,
          customerId: input.customerId,
          email: input.email,
          ...data,
        },
      });
      return 'created';
    } catch (error) {
      if (isUniqueViolation(error)) return 'exists';
      throw error;
    }
  }

  async mine(customerId: string): Promise<AlertSubscription[]> {
    const include = { variant: { include: { product: { select: { title: true, slug: true } } } } } as const;
    const [stock, price] = await Promise.all([
      this.prisma.backInStockSubscription.findMany({ where: { customerId }, include, take: 200 }),
      this.prisma.priceDropSubscription.findMany({ where: { customerId }, include, take: 200 }),
    ]);
    const all: AlertSubscription[] = [
      ...stock.map((row) => ({
        id: row.id,
        kind: 'back_in_stock' as const,
        variantId: row.variantId,
        productTitle: row.variant.product.title,
        details: row.variant.title ?? '',
        slug: row.variant.product.slug,
        priceAtSubscriptionCents: null,
        thresholdCents: null,
        createdAt: row.createdAt,
        notifiedAt: row.notifiedAt,
      })),
      ...price.map((row) => ({
        id: row.id,
        kind: 'price_drop' as const,
        variantId: row.variantId,
        productTitle: row.variant.product.title,
        details: row.variant.title ?? '',
        slug: row.variant.product.slug,
        priceAtSubscriptionCents: Number(row.priceAtSubscriptionCents),
        thresholdCents: row.thresholdCents === null ? null : Number(row.thresholdCents),
        createdAt: row.createdAt,
        notifiedAt: row.notifiedAt,
      })),
    ];
    return all.sort(
      (a, b) =>
        Number(a.notifiedAt !== null) - Number(b.notifiedAt !== null) ||
        b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }

  async remove(customerId: string, kind: AlertKind, id: string): Promise<boolean> {
    const where = { id, customerId };
    const removed =
      kind === 'back_in_stock'
        ? await this.prisma.backInStockSubscription.deleteMany({ where })
        : await this.prisma.priceDropSubscription.deleteMany({ where });
    return removed.count === 1;
  }

  async due(kind: AlertKind, limit: number): Promise<DueAlert[]> {
    const rows =
      kind === 'back_in_stock'
        ? await this.prisma.$queryRaw<{ id: string }[]>`
            SELECT s.id FROM back_in_stock_subscriptions s ${OFFER_JOINS}
            WHERE s.notified_at IS NULL AND ${SELLABLE}
              AND (va.variant_id IS NULL OR va.available_quantity > 0 OR va.allow_backorder)
            ORDER BY s.created_at LIMIT ${limit}`
        : await this.prisma.$queryRaw<{ id: string }[]>`
            SELECT s.id FROM price_drop_subscriptions s ${OFFER_JOINS}
            WHERE s.notified_at IS NULL AND ${SELLABLE}
              AND vp.price_cents < s.price_at_subscription_cents
              AND (s.threshold_cents IS NULL OR vp.price_cents <= s.threshold_cents)
            ORDER BY s.created_at LIMIT ${limit}`;
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const include = { variant: { include: OFFER_INCLUDE } } as const;
    const now = new Date();
    if (kind === 'back_in_stock') {
      const subs = await this.prisma.backInStockSubscription.findMany({
        where: { id: { in: ids } },
        include,
      });
      return subs.map((row) => ({
        id: row.id,
        kind,
        email: row.email,
        customerId: row.customerId,
        offer: offerOf(row.variant, now),
        priceAtSubscriptionCents: null,
      }));
    }
    const subs = await this.prisma.priceDropSubscription.findMany({ where: { id: { in: ids } }, include });
    return subs.map((row) => ({
      id: row.id,
      kind,
      email: row.email,
      customerId: row.customerId,
      offer: offerOf(row.variant, now),
      priceAtSubscriptionCents: Number(row.priceAtSubscriptionCents),
    }));
  }

  async markNotified(kind: AlertKind, id: string, now: Date): Promise<void> {
    if (kind === 'back_in_stock') {
      await this.prisma.backInStockSubscription.updateMany({ where: { id }, data: { notifiedAt: now } });
    } else {
      await this.prisma.priceDropSubscription.updateMany({ where: { id }, data: { notifiedAt: now } });
    }
  }
}

// ─── Consultas del backoffice ─────────────────────────────────────────────────

async function sendStats(db: Db, filter: Prisma.Sql): Promise<SendStats> {
  const [counts] = await db.$queryRaw<
    {
      sent: number;
      delivered: number;
      opened: number;
      clicked: number;
      bounced: number;
      complained: number;
      suppressed: number;
      failed: number;
    }[]
  >`
    SELECT count(*) FILTER (WHERE l.sent_at IS NOT NULL)::int AS sent,
      count(*) FILTER (WHERE l.delivered_at IS NOT NULL)::int AS delivered,
      count(*) FILTER (WHERE l.opened_at IS NOT NULL)::int AS opened,
      count(*) FILTER (WHERE l.clicked_at IS NOT NULL)::int AS clicked,
      count(*) FILTER (WHERE l.status = 'bounced')::int AS bounced,
      count(*) FILTER (WHERE l.status = 'complained')::int AS complained,
      count(*) FILTER (WHERE l.status = 'suppressed')::int AS suppressed,
      count(*) FILTER (WHERE l.status = 'failed' AND l.next_attempt_at IS NULL)::int AS failed
    FROM notification_log l WHERE ${filter}`;
  const [attributed] = await db.$queryRaw<{ orders: number; revenue: bigint }[]>`
    SELECT count(*)::int AS orders, COALESCE(sum(o.total_cents), 0)::bigint AS revenue
    FROM orders o
    WHERE o.paid_at IS NOT NULL AND o.status <> 'cancelled' AND EXISTS (
      SELECT 1 FROM notification_log l
      WHERE ${filter} AND l.customer_id = o.customer_id AND l.sent_at IS NOT NULL
        AND o.paid_at > l.sent_at AND o.paid_at <= l.sent_at + interval '5 days')`;
  return {
    ...counts!,
    attributedOrders: attributed!.orders,
    attributedRevenueCents: Number(attributed!.revenue),
  };
}

const flowLogs = (flowId: string) =>
  Prisma.sql`l.flow_enrollment_id IN (SELECT id FROM marketing_flow_enrollments WHERE flow_id = ${flowId}::uuid)`;
const campaignLogs = (campaignId: string) => Prisma.sql`l.campaign_id = ${campaignId}::uuid`;

@Injectable()
export class PrismaMarketingQueries implements MarketingQueries {
  constructor(private readonly prisma: PrismaService) {}

  async listFlows(): Promise<FlowSummary[]> {
    const rows = await this.prisma.marketingFlow.findMany({
      include: FLOW_INCLUDE,
      orderBy: [{ priority: 'desc' }, { code: 'asc' }],
    });
    const counts = await this.prisma.marketingFlowEnrollment.groupBy({
      by: ['flowId', 'status'],
      _count: { _all: true },
    });
    return rows.map((row) => this.summary(row, counts));
  }

  private summary(
    row: FlowRow,
    counts: { flowId: string; status: string; _count: { _all: number } }[],
  ): FlowSummary {
    const count = (status: string) =>
      counts.find((c) => c.flowId === row.id && c.status === status)?._count._all ?? 0;
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      trigger: row.trigger as FlowTrigger,
      priority: row.priority,
      topic: row.topic as MarketingTopic,
      segmentId: row.segmentId,
      inactivityDays: row.inactivityDays,
      isActive: row.isActive,
      activatedAt: row.activatedAt,
      version: row.version,
      steps: stepsOf(row),
      enrollments: { active: count('active'), completed: count('completed'), exited: count('exited') },
      updatedAt: row.updatedAt,
    };
  }

  async flowDetail(id: string): Promise<FlowDetail | null> {
    const row = await this.prisma.marketingFlow.findUnique({ where: { id }, include: FLOW_INCLUDE });
    if (row === null) return null;
    const [counts, exits, stats] = await Promise.all([
      this.prisma.marketingFlowEnrollment.groupBy({
        by: ['flowId', 'status'],
        where: { flowId: id },
        _count: { _all: true },
      }),
      this.prisma.marketingFlowEnrollment.groupBy({
        by: ['exitReason'],
        where: { flowId: id, status: 'exited' },
        _count: { _all: true },
      }),
      sendStats(this.prisma, flowLogs(id)),
    ]);
    return {
      ...this.summary(row, counts),
      exitReasons: Object.fromEntries(exits.map((e) => [e.exitReason ?? 'unknown', e._count._all])),
      stats,
    };
  }

  async listCampaigns(filter: CampaignFilter): Promise<{ items: CampaignSummary[]; total: number }> {
    const where: Prisma.MarketingCampaignWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.q === null
        ? {}
        : {
            OR: [
              { code: { contains: filter.q.toLowerCase() } },
              { name: { contains: filter.q, mode: 'insensitive' } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.marketingCampaign.findMany({
        where,
        include: { segment: { select: { name: true } } },
        orderBy: [{ createdAt: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.marketingCampaign.count({ where }),
    ]);
    return { items: rows.map((row) => this.campaignSummary(row)), total };
  }

  private campaignSummary(
    row: Prisma.MarketingCampaignGetPayload<{ include: { segment: { select: { name: true } } } }>,
  ): CampaignSummary {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      topic: row.topic as MarketingTopic,
      segmentId: row.segmentId,
      segmentName: row.segment?.name ?? null,
      status: row.status as CampaignStatus,
      scheduledAt: row.scheduledAt,
      startedAt: row.startedAt,
      sentAt: row.sentAt,
      cancelledAt: row.cancelledAt,
      recipientsCount: row.recipientsCount,
      version: row.version,
      updatedAt: row.updatedAt,
    };
  }

  async campaignDetail(id: string): Promise<CampaignDetail | null> {
    const row = await this.prisma.marketingCampaign.findUnique({
      where: { id },
      include: { ...CAMPAIGN_INCLUDE, segment: { select: { name: true } } },
    });
    if (row === null) return null;
    const [statuses, skips, stats] = await Promise.all([
      this.prisma.marketingCampaignRecipient.groupBy({
        by: ['status'],
        where: { campaignId: id },
        _count: { _all: true },
      }),
      this.prisma.marketingCampaignRecipient.groupBy({
        by: ['skipReason'],
        where: { campaignId: id, status: 'skipped' },
        _count: { _all: true },
      }),
      sendStats(this.prisma, campaignLogs(id)),
    ]);
    const count = (status: string) => statuses.find((s) => s.status === status)?._count._all ?? 0;
    return {
      ...this.campaignSummary(row),
      content: contentOf(row),
      templateCode: templateCodeOf(row.code),
      recipients: { pending: count('pending'), sent: count('sent'), skipped: count('skipped') },
      skipReasons: Object.fromEntries(skips.map((s) => [s.skipReason ?? 'unknown', s._count._all])),
      stats,
    };
  }

  async audienceSize(segmentId: string | null, topic: MarketingTopic): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (${audienceSql(segmentId, topic)}) a`;
    return row?.n ?? 0;
  }
}

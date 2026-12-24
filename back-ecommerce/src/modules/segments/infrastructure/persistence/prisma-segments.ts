import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { RFM_PERIOD_DAYS, RFM_SEGMENTS } from '../../domain/rfm';
import {
  parseSegmentRules,
  Segment,
  type SegmentCondition,
  type SegmentField,
  type SegmentRules,
  type SegmentType,
} from '../../domain/segment';
import {
  type AddMembersResult,
  type CustomerRef,
  type CustomerSegmentation,
  type MembershipRefresh,
  type MetricsRefresh,
  type RfmDistribution,
  type SegmentationStore,
  type SegmentListFilter,
  type SegmentMember,
  type SegmentQueries,
  type SegmentRepository,
  type SegmentSummary,
} from '../../application/ports';

type Db = PrismaService | Prisma.TransactionClient;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const DAY_MS = 86_400_000;

function rulesOf(row: { id: string; rules: Prisma.JsonValue }): SegmentRules | null {
  if (row.rules === null) return null;
  const parsed = parseSegmentRules(row.rules as never);
  if (!parsed.ok) throw new Error(`Reglas inválidas en el segmento ${row.id}: ${parsed.error.message}`);
  return parsed.value;
}

type SegmentRow = Prisma.SegmentGetPayload<object>;

function segmentOf(row: SegmentRow): Segment {
  return Segment.restore({
    id: row.id,
    code: row.code,
    type: row.type,
    name: row.name,
    description: row.description,
    rules: rulesOf(row),
    isActive: row.isActive,
    version: row.version,
  });
}

function summaryOf(row: SegmentRow): SegmentSummary {
  return {
    ...segmentOf(row).snapshot,
    membersCount: row.membersCount,
    lastComputedAt: row.lastComputedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ── Repositorio ──────────────────────────────────────────────────────────────

@Injectable()
export class PrismaSegmentRepository implements SegmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Segment | null> {
    const row = await this.prisma.segment.findUnique({ where: { id } });
    return row === null ? null : segmentOf(row);
  }

  async create(segment: Segment, createdBy: string): Promise<boolean> {
    const s = segment.snapshot;
    try {
      await this.prisma.segment.create({
        data: {
          id: s.id,
          code: s.code,
          name: s.name,
          description: s.description,
          type: s.type,
          rules: s.rules === null ? Prisma.DbNull : (s.rules as unknown as Prisma.InputJsonValue),
          isActive: s.isActive,
          createdBy,
          version: s.version,
        },
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async save(segment: Segment, expectedVersion: number): Promise<void> {
    const s = segment.snapshot;
    const updated = await this.prisma.segment.updateMany({
      where: { id: s.id, version: expectedVersion },
      data: {
        name: s.name,
        description: s.description,
        rules: s.rules === null ? Prisma.DbNull : (s.rules as unknown as Prisma.InputJsonValue),
        isActive: s.isActive,
        version: s.version,
      },
    });
    if (updated.count === 0) throw new ConcurrencyConflictError('Segment', s.id);
  }
}

// ── Reglas → SQL ─────────────────────────────────────────────────────────────

/**
 * Expresión SQL de cada campo sobre `customers c LEFT JOIN customer_metrics m`. `$1` es la fecha de
 * Lima de hoy. Sin pedidos, las fechas de pedido son NULL y la comparación no se cumple.
 */
const FIELD_SQL: Record<SegmentField, string> = {
  orders_count: 'COALESCE(m.orders_count, 0)',
  orders_last_365_days: 'COALESCE(m.orders_last_365_days, 0)',
  total_spent_cents: 'COALESCE(m.total_spent_cents, 0)',
  spent_last_365_days_cents: 'COALESCE(m.spent_last_365_days_cents, 0)',
  average_order_value_cents: 'COALESCE(m.average_order_value_cents, 0)',
  returns_count: 'COALESCE(m.returns_count, 0)',
  days_since_last_order: `($1::date - (m.last_order_at AT TIME ZONE 'America/Lima')::date)`,
  days_since_first_order: `($1::date - (m.first_order_at AT TIME ZONE 'America/Lima')::date)`,
  days_since_registration: `($1::date - (c.created_at AT TIME ZONE 'America/Lima')::date)`,
  nps_last_score: 'm.nps_last_score',
  loyalty_points: `COALESCE((SELECT va.balance FROM value_accounts va
                              WHERE va.customer_id = c.id AND va.type = 'loyalty_points'), 0)`,
  rfm_segment: 'm.rfm_segment',
  customer_type: 'c.customer_type::text',
  marketing_email_consent: `COALESCE((SELECT k.action = 'granted' FROM consents k
                                       WHERE k.customer_id = c.id AND k.purpose = 'marketing_email'
                                       ORDER BY k.occurred_at DESC, k.id DESC LIMIT 1), false)`,
};

const NUMBER_SQL = { gte: '>=', lte: '<=', eq: '=' } as const;

/** Último hecho de `profiling` = otorgado (Ley 29733: sin él no se segmenta dinámicamente). */
const PROFILING_SQL = `COALESCE((SELECT k.action = 'granted' FROM consents k
                                 WHERE k.customer_id = c.id AND k.purpose = 'profiling'
                                 ORDER BY k.occurred_at DESC, k.id DESC LIMIT 1), false)`;

function conditionSql(condition: SegmentCondition, params: unknown[]): string {
  const expression = FIELD_SQL[condition.field];
  params.push(condition.value);
  const at = `$${params.length}`;
  if (typeof condition.value === 'boolean') return `(${expression}) = ${at}::boolean`;
  if (Array.isArray(condition.value)) {
    return condition.op === 'in'
      ? `(${expression}) = ANY(${at}::text[])`
      : `((${expression}) IS NULL OR NOT ((${expression}) = ANY(${at}::text[])))`;
  }
  return `(${expression}) ${NUMBER_SQL[condition.op as keyof typeof NUMBER_SQL]} ${at}::bigint`;
}

/**
 * `SELECT c.id … FROM customers c …` de los clientes activos con `profiling` que cumplen las reglas.
 * `params[0]` (el `$1`) es la fecha de Lima; las condiciones agregan los suyos detrás de los que ya
 * haya en `params`.
 */
export function matchingCustomersSql(rules: SegmentRules, params: unknown[], columns = 'c.id'): string {
  const joiner = rules.match === 'all' ? ' AND ' : ' OR ';
  const conditions = rules.conditions.map((condition) => conditionSql(condition, params)).join(joiner);
  return `SELECT ${columns}
            FROM customers c
            LEFT JOIN customer_metrics m ON m.customer_id = c.id
           WHERE c.status = 'active' AND $1::date IS NOT NULL AND ${PROFILING_SQL} AND (${conditions})`;
}

/** `CASE` del segmento RFM a partir de la tabla del dominio (r, f y m ya calculados). */
const RFM_CASE = `CASE ${RFM_SEGMENTS.map(
  (s) =>
    `WHEN r BETWEEN ${s.recency[0]} AND ${s.recency[1]}
          AND (f + mo + 1) / 2 BETWEEN ${s.frequencyMonetary[0]} AND ${s.frequencyMonetary[1]} THEN '${s.code}'`,
).join(' ')} ELSE 'lost' END`;

const quintileSql = (orderBy: string) =>
  `LEAST(5, 1 + (5 * (RANK() OVER (ORDER BY ${orderBy}) - 1)) / COUNT(*) OVER ())::smallint`;

// ── Cálculo ──────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaSegmentationStore implements SegmentationStore {
  constructor(private readonly prisma: PrismaService) {}

  async refreshMetrics(now: Date): Promise<MetricsRefresh> {
    const since = new Date(now.getTime() - RFM_PERIOD_DAYS * DAY_MS);
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          DELETE FROM customer_metrics m USING customers c
           WHERE c.id = m.customer_id AND c.status = 'anonymized'`;
        // Un pedido pagado y cancelado (devuelto) no cuenta; el gasto es neto de devoluciones y de
        // contracargos perdidos.
        const customers = await tx.$executeRaw`
          WITH paid AS (
            SELECT o.customer_id, o.paid_at,
                   GREATEST(o.total_cents - o.refunded_cents - COALESCE((
                     SELECT sum(d.amount_cents) FROM disputes d JOIN payments p ON p.id = d.payment_id
                      WHERE p.order_id = o.id AND d.status = 'lost'), 0), 0) AS net
              FROM orders o
             WHERE o.customer_id IS NOT NULL AND o.paid_at IS NOT NULL AND o.status <> 'cancelled'
          ), agg AS (
            SELECT customer_id,
                   count(*)::int AS orders_count,
                   sum(net)::bigint AS total,
                   min(paid_at) AS first_at,
                   max(paid_at) AS last_at,
                   (count(*) FILTER (WHERE paid_at >= ${since}))::int AS orders_365,
                   COALESCE(sum(net) FILTER (WHERE paid_at >= ${since}), 0)::bigint AS spent_365
              FROM paid GROUP BY customer_id
          ), rets AS (
            SELECT customer_id, count(*)::int AS returns
              FROM return_requests
             WHERE customer_id IS NOT NULL AND status NOT IN ('rejected', 'cancelled')
             GROUP BY customer_id
          ), nps AS (
            SELECT DISTINCT ON (r.customer_id) r.customer_id, r.score
              FROM survey_responses r JOIN surveys s ON s.id = r.survey_id
             WHERE s.type = 'nps' AND r.customer_id IS NOT NULL AND r.score IS NOT NULL
             ORDER BY r.customer_id, r.responded_at DESC
          )
          INSERT INTO customer_metrics AS cm (
            customer_id, orders_count, total_spent_cents, average_order_value_cents, first_order_at,
            last_order_at, orders_last_365_days, spent_last_365_days_cents, returns_count, nps_last_score,
            rfm_recency, rfm_frequency, rfm_monetary, rfm_segment, computed_at)
          SELECT c.id, COALESCE(a.orders_count, 0), COALESCE(a.total, 0),
                 CASE WHEN COALESCE(a.orders_count, 0) > 0 THEN a.total / a.orders_count ELSE 0 END,
                 a.first_at, a.last_at, COALESCE(a.orders_365, 0), COALESCE(a.spent_365, 0),
                 COALESCE(r.returns, 0), n.score, NULL, NULL, NULL, NULL, ${now}
            FROM customers c
            LEFT JOIN agg a ON a.customer_id = c.id
            LEFT JOIN rets r ON r.customer_id = c.id
            LEFT JOIN nps n ON n.customer_id = c.id
           WHERE c.status <> 'anonymized'
          ON CONFLICT (customer_id) DO UPDATE SET
            orders_count = EXCLUDED.orders_count,
            total_spent_cents = EXCLUDED.total_spent_cents,
            average_order_value_cents = EXCLUDED.average_order_value_cents,
            first_order_at = EXCLUDED.first_order_at,
            last_order_at = EXCLUDED.last_order_at,
            orders_last_365_days = EXCLUDED.orders_last_365_days,
            spent_last_365_days_cents = EXCLUDED.spent_last_365_days_cents,
            returns_count = EXCLUDED.returns_count,
            nps_last_score = EXCLUDED.nps_last_score,
            rfm_recency = NULL, rfm_frequency = NULL, rfm_monetary = NULL, rfm_segment = NULL,
            computed_at = EXCLUDED.computed_at`;
        // RFM por quintiles entre quienes alguna vez compraron (empates con el mismo puntaje).
        const ranked = await tx.$executeRawUnsafe(`
          WITH scores AS (
            SELECT customer_id,
                   ${quintileSql(`(last_order_at AT TIME ZONE 'America/Lima')::date`)} AS r,
                   ${quintileSql('orders_last_365_days')} AS f,
                   ${quintileSql('spent_last_365_days_cents')} AS mo
              FROM customer_metrics WHERE orders_count > 0
          )
          UPDATE customer_metrics cm
             SET rfm_recency = s.r, rfm_frequency = s.f, rfm_monetary = s.mo, rfm_segment = ${RFM_CASE}
            FROM scores s
           WHERE cm.customer_id = s.customer_id`);
        return { customers, ranked };
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  }

  async refreshMembers(
    segment: { readonly id: string; readonly type: SegmentType; readonly rules: SegmentRules | null },
    now: Date,
  ): Promise<MembershipRefresh> {
    return this.prisma.$transaction(
      async (tx) => {
        // Una sola corrida por segmento a la vez.
        await tx.$queryRaw`SELECT id FROM segments WHERE id = ${segment.id}::uuid FOR UPDATE`;
        if (segment.type === 'static' || segment.rules === null) {
          const members = await recount(tx, segment.id, now);
          return { members, added: 0, removed: 0 };
        }
        const params: unknown[] = [limaDate(now), segment.id, now];
        const matched = matchingCustomersSql(segment.rules, params);
        const [row] = await tx.$queryRawUnsafe<{ members: bigint; added: bigint; removed: bigint }[]>(
          `WITH matched AS (${matched}),
                removed AS (
                  DELETE FROM segment_memberships sm
                   WHERE sm.segment_id = $2::uuid
                     AND NOT EXISTS (SELECT 1 FROM matched x WHERE x.id = sm.customer_id)
                  RETURNING 1),
                added AS (
                  INSERT INTO segment_memberships (segment_id, customer_id, added_at)
                  SELECT $2::uuid, x.id, $3::timestamptz FROM matched x
                  ON CONFLICT DO NOTHING
                  RETURNING 1)
           SELECT (SELECT count(*) FROM matched) AS members,
                  (SELECT count(*) FROM added) AS added,
                  (SELECT count(*) FROM removed) AS removed`,
          ...params,
        );
        const members = Number(row!.members);
        await tx.segment.update({
          where: { id: segment.id },
          data: { membersCount: members, lastComputedAt: now },
        });
        return { members, added: Number(row!.added), removed: Number(row!.removed) };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  async preview(
    rules: SegmentRules,
    now: Date,
    sample: number,
  ): Promise<{ count: number; sample: CustomerRef[] }> {
    const params: unknown[] = [limaDate(now)];
    const matched = matchingCustomersSql(rules, params, 'c.id, c.email, c.first_name, c.last_name');
    const [count] = await this.prisma.$queryRawUnsafe<{ count: bigint }[]>(
      `SELECT count(*) AS count FROM (${matched}) x`,
      ...params,
    );
    params.push(sample);
    const rows = await this.prisma.$queryRawUnsafe<
      { id: string; email: string; first_name: string; last_name: string }[]
    >(`${matched} ORDER BY c.created_at DESC, c.id LIMIT $${params.length}`, ...params);
    return {
      count: Number(count!.count),
      sample: rows.map((r) => ({
        customerId: r.id,
        email: r.email,
        firstName: r.first_name,
        lastName: r.last_name,
      })),
    };
  }

  async addMembers(
    segmentId: string,
    emails: readonly string[],
    staffId: string,
    now: Date,
  ): Promise<AddMembersResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM segments WHERE id = ${segmentId}::uuid FOR UPDATE`;
      const customers = await tx.customer.findMany({
        where: { email: { in: [...emails] }, status: 'active' },
        select: { id: true, email: true },
      });
      const created = await tx.segmentMembership.createMany({
        data: customers.map((c) => ({ segmentId, customerId: c.id, addedAt: now, addedBy: staffId })),
        skipDuplicates: true,
      });
      await recount(tx, segmentId, now);
      const found = new Set(customers.map((c) => c.email));
      return {
        added: created.count,
        alreadyMembers: customers.length - created.count,
        notFound: emails.filter((email) => !found.has(email)),
      };
    });
  }

  async removeMember(segmentId: string, customerId: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM segments WHERE id = ${segmentId}::uuid FOR UPDATE`;
      const deleted = await tx.segmentMembership.deleteMany({ where: { segmentId, customerId } });
      if (deleted.count === 0) return false;
      await recount(tx, segmentId, now);
      return true;
    });
  }

  async activeDynamic(): Promise<{ id: string; code: string; rules: SegmentRules }[]> {
    const rows = await this.prisma.segment.findMany({
      where: { type: 'dynamic', isActive: true },
      orderBy: { code: 'asc' },
    });
    return rows.map((row) => ({ id: row.id, code: row.code, rules: rulesOf(row)! }));
  }
}

async function recount(db: Db, segmentId: string, now: Date): Promise<number> {
  const members = await db.segmentMembership.count({ where: { segmentId } });
  await db.segment.update({ where: { id: segmentId }, data: { membersCount: members, lastComputedAt: now } });
  return members;
}

// ── Consultas ────────────────────────────────────────────────────────────────

const num = (value: bigint | number | null | undefined): number =>
  value === null || value === undefined ? 0 : Number(value);

@Injectable()
export class PrismaSegmentQueries implements SegmentQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: SegmentListFilter): Promise<{ items: SegmentSummary[]; total: number }> {
    const where: Prisma.SegmentWhereInput = {
      ...(filter.type === null ? {} : { type: filter.type }),
      ...(filter.active === null ? {} : { isActive: filter.active }),
      ...(filter.q === null
        ? {}
        : {
            OR: [
              { code: { contains: filter.q, mode: 'insensitive' } },
              { name: { contains: filter.q, mode: 'insensitive' } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.segment.findMany({
        where,
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.segment.count({ where }),
    ]);
    return { items: rows.map(summaryOf), total };
  }

  async detail(id: string): Promise<SegmentSummary | null> {
    const row = await this.prisma.segment.findUnique({ where: { id } });
    return row === null ? null : summaryOf(row);
  }

  async members(
    segmentId: string,
    q: string | null,
    page: number,
    pageSize: number,
  ): Promise<{ items: SegmentMember[]; total: number }> {
    const where: Prisma.SegmentMembershipWhereInput = {
      segmentId,
      ...(q === null
        ? {}
        : {
            customer: {
              OR: [
                { email: { contains: q.toLowerCase() } },
                { firstName: { contains: q, mode: 'insensitive' } },
                { lastName: { contains: q, mode: 'insensitive' } },
              ],
            },
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.segmentMembership.findMany({
        where,
        include: { customer: { include: { metrics: true } } },
        orderBy: [{ addedAt: 'desc' }, { customerId: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.segmentMembership.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        customerId: row.customerId,
        email: row.customer.email,
        firstName: row.customer.firstName,
        lastName: row.customer.lastName,
        addedAt: row.addedAt,
        addedBy: row.addedBy,
        rfmSegment: row.customer.metrics?.rfmSegment ?? null,
        ordersCount: row.customer.metrics?.ordersCount ?? 0,
        totalSpentCents: num(row.customer.metrics?.totalSpentCents),
        lastOrderAt: row.customer.metrics?.lastOrderAt ?? null,
      })),
      total,
    };
  }

  async customer(customerId: string): Promise<CustomerSegmentation | null> {
    const row = await this.prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        metrics: true,
        segmentMemberships: { include: { segment: true }, orderBy: { addedAt: 'desc' } },
        consents: {
          where: { purpose: 'profiling' },
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          take: 1,
        },
      },
    });
    if (row === null || row.status === 'anonymized') return null;
    const m = row.metrics;
    return {
      customerId: row.id,
      email: row.email,
      profilingConsent: row.consents[0]?.action === 'granted',
      metrics:
        m === null
          ? null
          : {
              ordersCount: m.ordersCount,
              ordersLast365Days: m.ordersLast365Days,
              totalSpentCents: num(m.totalSpentCents),
              spentLast365DaysCents: num(m.spentLast365DaysCents),
              averageOrderValueCents: num(m.averageOrderValueCents),
              firstOrderAt: m.firstOrderAt,
              lastOrderAt: m.lastOrderAt,
              returnsCount: m.returnsCount,
              npsLastScore: m.npsLastScore,
              rfm:
                m.rfmSegment === null
                  ? null
                  : {
                      recency: m.rfmRecency!,
                      frequency: m.rfmFrequency!,
                      monetary: m.rfmMonetary!,
                      segment: m.rfmSegment,
                    },
              computedAt: m.computedAt,
            },
      segments: row.segmentMemberships.map((membership) => ({
        id: membership.segment.id,
        code: membership.segment.code,
        name: membership.segment.name,
        type: membership.segment.type,
        isActive: membership.segment.isActive,
        addedAt: membership.addedAt,
      })),
    };
  }

  async rfm(): Promise<{ computedAt: Date | null; ranked: number; segments: RfmDistribution[] }> {
    const [groups, latest] = await Promise.all([
      this.prisma.customerMetrics.groupBy({
        by: ['rfmSegment'],
        where: { rfmSegment: { not: null } },
        _count: { _all: true },
        _sum: { totalSpentCents: true },
      }),
      this.prisma.customerMetrics.aggregate({ _max: { computedAt: true } }),
    ]);
    const segments = groups.map((g) => ({
      segment: g.rfmSegment!,
      customers: g._count._all,
      totalSpentCents: num(g._sum.totalSpentCents),
    }));
    return {
      computedAt: latest._max.computedAt,
      ranked: segments.reduce((sum, s) => sum + s.customers, 0),
      segments,
    };
  }
}

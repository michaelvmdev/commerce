import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type FeedbackQueries,
  type FollowUpFilter,
  type FollowUpRepository,
  type FollowUpSummary,
  type FollowUpView,
  type InvitationCandidate,
  type InvitationStore,
  type NewInvitation,
  type ResponseDetail,
  type ResponseFilter,
  type ResponseStore,
  type ResponseSummary,
  type SurveyRepository,
  type SurveyTokens,
  type TokenInvitation,
} from '../../application/ports';
import { deliveryDelayOf, deliveryTrigger, SCALES, Survey, type SurveyType } from '../../domain/survey';
import {
  type FeedbackTheme,
  FollowUp,
  type FollowUpStatus,
  type NpsCategory,
  type ResponseRecord,
} from '../../domain/survey-response';

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const surveyInclude = { questions: { orderBy: { position: 'asc' } } } satisfies Prisma.SurveyInclude;
type SurveyRow = Prisma.SurveyGetPayload<{ include: typeof surveyInclude }>;

function surveyOf(row: SurveyRow): Survey {
  const scaled = row.questions.find((question) => question.scale !== 'text');
  const comment = row.questions.find((question) => question.scale === 'text');
  return Survey.restore({
    id: row.id,
    code: row.code,
    type: row.type as SurveyType,
    name: row.name,
    // Un disparador que aún no se implementa queda con 0 días: no se puede activar sin corregirlo.
    delayDays: deliveryDelayOf(row.trigger) ?? 0,
    frequencyDays: row.frequencyDays,
    question: scaled?.text ?? '',
    commentQuestion: comment?.text ?? null,
    isActive: row.isActive,
    version: row.version,
  });
}

@Injectable()
export class PrismaSurveyRepository implements SurveyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<Survey[]> {
    // Las `custom` (cuestionarios libres) aún no se implementan.
    const rows = await this.prisma.survey.findMany({
      where: { type: { in: ['nps', 'csat', 'ces'] } },
      include: surveyInclude,
      orderBy: { code: 'asc' },
    });
    return rows.map(surveyOf);
  }

  async findByCode(code: string): Promise<Survey | null> {
    const row = await this.prisma.survey.findUnique({ where: { code }, include: surveyInclude });
    return row === null || row.type === 'custom' ? null : surveyOf(row);
  }

  async create(survey: Survey): Promise<boolean> {
    const s = survey.snapshot();
    try {
      await this.prisma.survey.create({
        data: {
          id: s.id,
          code: s.code,
          type: s.type,
          name: s.name,
          trigger: deliveryTrigger(s.delayDays),
          frequencyDays: s.frequencyDays,
          isActive: s.isActive,
          questions: {
            create: [
              { position: 1, text: s.question, scale: SCALES[s.type].code, isRequired: true },
              ...(s.commentQuestion === null
                ? []
                : [{ position: 2, text: s.commentQuestion, scale: 'text', isRequired: false }]),
            ],
          },
        },
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async save(survey: Survey, expectedVersion: number): Promise<void> {
    const s = survey.snapshot();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.survey.updateMany({
        where: { id: s.id, version: expectedVersion },
        data: {
          name: s.name,
          trigger: deliveryTrigger(s.delayDays),
          frequencyDays: s.frequencyDays,
          isActive: s.isActive,
          version: { increment: 1 },
        },
      });
      if (updated.count === 0) throw new ConcurrencyConflictError('Survey', s.id);
      await tx.surveyQuestion.upsert({
        where: { surveyId_position: { surveyId: s.id, position: 1 } },
        create: {
          surveyId: s.id,
          position: 1,
          text: s.question,
          scale: SCALES[s.type].code,
          isRequired: true,
        },
        update: { text: s.question, scale: SCALES[s.type].code },
      });
      if (s.commentQuestion === null) {
        await tx.surveyQuestion.deleteMany({ where: { surveyId: s.id, position: 2 } });
      } else {
        await tx.surveyQuestion.upsert({
          where: { surveyId_position: { surveyId: s.id, position: 2 } },
          create: { surveyId: s.id, position: 2, text: s.commentQuestion, scale: 'text', isRequired: false },
          update: { text: s.commentQuestion, scale: 'text', isRequired: false },
        });
      }
    });
    survey.persistedAs(expectedVersion + 1);
  }
}

@Injectable()
export class PrismaInvitationStore implements InvitationStore {
  constructor(private readonly prisma: PrismaService) {}

  async candidates(
    survey: { id: string; type: SurveyType; frequencyDays: number | null },
    deliveredFrom: Date,
    deliveredTo: Date,
    now: Date,
    limit: number,
  ): Promise<InvitationCandidate[]> {
    const frequency =
      survey.frequencyDays === null || survey.frequencyDays === 0
        ? Prisma.empty
        : Prisma.sql`AND NOT EXISTS (
            SELECT 1 FROM survey_invitations i JOIN surveys sv ON sv.id = i.survey_id
             WHERE i.email = d.email AND sv.type = CAST(${survey.type} AS survey_type)
               AND i.created_at > ${now}::timestamptz - make_interval(days => ${survey.frequencyDays}::int))`;
    const rows = await this.prisma.$queryRaw<
      {
        order_id: string;
        order_number: bigint;
        customer_id: string | null;
        email: string;
        first_name: string | null;
      }[]
    >`
      WITH delivered AS (
        SELECT o.id, o.number, o.customer_id,
               lower(coalesce(c.email, o.email)) AS email,
               coalesce(c.first_name, nullif(split_part(btrim(o.customer_name), ' ', 1), '')) AS first_name,
               max(s.delivered_at) AS last_delivered
          FROM orders o
          LEFT JOIN customers c ON c.id = o.customer_id
          JOIN order_shipments s ON s.order_id = o.id
         WHERE o.status IN ('confirmed', 'completed') AND o.fulfillment_status = 'delivered'
           AND (o.customer_id IS NULL OR c.status = 'active')
           AND NOT EXISTS (SELECT 1 FROM survey_invitations i WHERE i.context_type = 'order' AND i.context_id = o.id)
         GROUP BY o.id, c.id
        HAVING bool_and(s.status = 'delivered' AND s.delivered_at IS NOT NULL)
      )
      SELECT d.id AS order_id, d.number AS order_number, d.customer_id, d.email, d.first_name
        FROM delivered d
       WHERE d.last_delivered >= ${deliveredFrom} AND d.last_delivered <= ${deliveredTo}
         AND d.email NOT LIKE '%@anonimizado.invalid'
         AND NOT EXISTS (SELECT 1 FROM complaints k
                          WHERE lower(k.consumer_email) = d.email AND k.status IN ('filed', 'in_review'))
         AND NOT EXISTS (SELECT 1 FROM notification_preferences np
                          WHERE np.customer_id = d.customer_id AND np.channel = 'email'
                            AND np.topic = 'surveys' AND NOT np.enabled)
         ${frequency}
       ORDER BY d.last_delivered, d.id
       LIMIT ${limit}`;
    return rows.map((row) => ({
      orderId: row.order_id,
      orderNumber: Number(row.order_number),
      customerId: row.customer_id,
      email: row.email,
      firstName: row.first_name,
    }));
  }

  async create(invitation: NewInvitation): Promise<boolean> {
    try {
      await this.prisma.surveyInvitation.create({ data: { ...invitation } });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async recordSend(
    invitationId: string,
    status: 'sent' | 'duplicate' | 'suppressed' | 'failed',
    notificationLogId: string | null,
    sentAt: Date | null,
  ): Promise<void> {
    await this.prisma.surveyInvitation.update({
      where: { id: invitationId },
      data: { sendStatus: status, notificationLogId, sentAt },
    });
  }
}

@Injectable()
export class PrismaResponseStore implements ResponseStore {
  constructor(private readonly prisma: PrismaService) {}

  async byTokenHash(tokenHash: string): Promise<TokenInvitation | null> {
    const row = await this.prisma.surveyInvitation.findUnique({
      where: { tokenHash },
      include: { survey: { include: surveyInclude } },
    });
    if (row === null) return null;
    return {
      invitation: {
        id: row.id,
        surveyId: row.surveyId,
        customerId: row.customerId,
        expiresAt: row.expiresAt,
        respondedAt: row.respondedAt,
      },
      survey: surveyOf(row.survey).snapshot(),
    };
  }

  async record(response: ResponseRecord, followUpId: string | null): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const marked = await tx.surveyInvitation.updateMany({
        where: { id: response.invitationId, respondedAt: null },
        data: { respondedAt: response.respondedAt },
      });
      if (marked.count === 0) return false;
      await tx.surveyResponse.create({
        data: {
          id: response.id,
          invitationId: response.invitationId,
          surveyId: response.surveyId,
          customerId: response.customerId,
          score: response.score,
          npsCategory: response.npsCategory,
          comment: response.comment,
          respondedAt: response.respondedAt,
        },
      });
      if (followUpId !== null && response.followUpDueAt !== null) {
        await tx.surveyFollowUp.create({
          data: { id: followUpId, responseId: response.id, dueAt: response.followUpDueAt },
        });
      }
      return true;
    });
  }

  async setThemes(responseId: string, themes: readonly FeedbackTheme[]): Promise<boolean> {
    const updated = await this.prisma.surveyResponse.updateMany({
      where: { id: responseId },
      data: { themes: [...themes] },
    });
    return updated.count > 0;
  }
}

type FollowUpRow = Prisma.SurveyFollowUpGetPayload<object>;

const followUpOf = (row: FollowUpRow) =>
  FollowUp.restore({
    id: row.id,
    responseId: row.responseId,
    status: row.status as FollowUpStatus,
    assignedToStaffId: row.assignedToStaffId,
    note: row.note,
    dueAt: row.dueAt,
    resolvedAt: row.resolvedAt,
    resolvedByStaffId: row.resolvedByStaffId,
    version: row.version,
  });

@Injectable()
export class PrismaFollowUpRepository implements FollowUpRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<FollowUp | null> {
    const row = await this.prisma.surveyFollowUp.findUnique({ where: { id } });
    return row === null ? null : followUpOf(row);
  }

  async save(followUp: FollowUp, expectedVersion: number): Promise<void> {
    const s = followUp.snapshot();
    const updated = await this.prisma.surveyFollowUp.updateMany({
      where: { id: s.id, version: expectedVersion },
      data: {
        status: s.status,
        assignedToStaffId: s.assignedToStaffId,
        note: s.note,
        resolvedAt: s.resolvedAt,
        resolvedByStaffId: s.resolvedByStaffId,
        version: { increment: 1 },
      },
    });
    if (updated.count === 0) throw new ConcurrencyConflictError('SurveyFollowUp', s.id);
    followUp.persistedAs(expectedVersion + 1);
  }
}

/** Token de la invitación: 32 bytes aleatorios en base64url; en la BD solo su SHA-256. */
export class CryptoSurveyTokens implements SurveyTokens {
  issue(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hash(token) };
  }

  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}

// ─── Consultas ───────────────────────────────────────────────────────────────

const responseInclude = {
  survey: { select: { code: true, type: true, name: true, questions: { orderBy: { position: 'asc' } } } },
  invitation: {
    select: {
      email: true,
      contextType: true,
      contextId: true,
      customer: { select: { firstName: true, lastName: true } },
    },
  },
  followUps: true,
} satisfies Prisma.SurveyResponseInclude;
type ResponseRow = Prisma.SurveyResponseGetPayload<{ include: typeof responseInclude }>;

const followUpView = (row: FollowUpRow, now: Date): FollowUpView => ({
  id: row.id,
  status: row.status as FollowUpStatus,
  assignedToStaffId: row.assignedToStaffId,
  note: row.note,
  dueAt: row.dueAt,
  overdue: row.status === 'open' && row.dueAt !== null && row.dueAt.getTime() < now.getTime(),
  resolvedAt: row.resolvedAt,
  resolvedByStaffId: row.resolvedByStaffId,
  version: row.version,
});

/** Número de pedido de cada invitación con contexto `order`. */
async function orderNumbers(
  prisma: PrismaService,
  contexts: readonly { contextType: string | null; contextId: string | null }[],
): Promise<Map<string, number>> {
  const ids = [
    ...new Set(
      contexts
        .filter((c) => c.contextType === 'order' && c.contextId !== null)
        .map((c) => c.contextId as string),
    ),
  ];
  if (ids.length === 0) return new Map();
  const rows = await prisma.order.findMany({
    where: { id: { in: ids } },
    select: { id: true, number: true },
  });
  return new Map(rows.map((row) => [row.id, Number(row.number)]));
}

@Injectable()
export class PrismaFeedbackQueries implements FeedbackQueries {
  constructor(private readonly prisma: PrismaService) {}

  async responses(filter: ResponseFilter): Promise<{ items: ResponseSummary[]; total: number }> {
    const followUpScores: Prisma.SurveyResponseWhereInput = {
      OR: [
        { survey: { type: 'nps' }, score: { lte: 6 } },
        { survey: { type: 'csat' }, score: { lte: 2 } },
        { survey: { type: 'ces' }, score: { lte: 3 } },
      ],
    };
    const where: Prisma.SurveyResponseWhereInput = {
      AND: [
        filter.surveyCode === null ? {} : { survey: { code: filter.surveyCode } },
        filter.category === null ? {} : { npsCategory: filter.category },
        filter.needsFollowUp ? followUpScores : {},
        filter.withComment ? { comment: { not: null } } : {},
        filter.theme === null ? {} : { themes: { has: filter.theme } },
        filter.from === null ? {} : { respondedAt: { gte: filter.from } },
        filter.to === null ? {} : { respondedAt: { lte: filter.to } },
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.surveyResponse.findMany({
        where,
        include: responseInclude,
        orderBy: [{ respondedAt: 'desc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.surveyResponse.count({ where }),
    ]);
    const numbers = await orderNumbers(
      this.prisma,
      rows.map((row) => row.invitation),
    );
    return { items: rows.map((row) => this.summary(row, numbers)), total };
  }

  async response(responseId: string, now: Date): Promise<ResponseDetail | null> {
    const row = await this.prisma.surveyResponse.findUnique({
      where: { id: responseId },
      include: responseInclude,
    });
    if (row === null) return null;
    const numbers = await orderNumbers(this.prisma, [row.invitation]);
    const customer = row.invitation.customer;
    const followUp = row.followUps[0];
    return {
      ...this.summary(row, numbers),
      surveyName: row.survey.name,
      question: row.survey.questions.find((q) => q.scale !== 'text')?.text ?? '',
      commentQuestion: row.survey.questions.find((q) => q.scale === 'text')?.text ?? null,
      customerName:
        customer === null ? null : [customer.firstName, customer.lastName].filter(Boolean).join(' '),
      orderId: row.invitation.contextType === 'order' ? row.invitation.contextId : null,
      followUp: followUp === undefined ? null : followUpView(followUp, now),
    };
  }

  async followUps(filter: FollowUpFilter, now: Date): Promise<{ items: FollowUpSummary[]; total: number }> {
    const where: Prisma.SurveyFollowUpWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.overdue ? { status: 'open', dueAt: { lt: now } } : {}),
      ...(filter.assignedToStaffId === null ? {} : { assignedToStaffId: filter.assignedToStaffId }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.surveyFollowUp.findMany({
        where,
        include: { response: { include: responseInclude } },
        // Abiertos primero ('open' < 'resolved'), los que vencen antes arriba.
        orderBy: [{ status: 'asc' }, { dueAt: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.surveyFollowUp.count({ where }),
    ]);
    const numbers = await orderNumbers(
      this.prisma,
      rows.map((row) => row.response.invitation),
    );
    return {
      items: rows.map((row) => {
        const summary = this.summary(row.response, numbers);
        return {
          ...followUpView(row, now),
          responseId: row.responseId,
          surveyCode: summary.surveyCode,
          score: summary.score,
          comment: summary.comment,
          email: summary.email,
          orderNumber: summary.orderNumber,
          respondedAt: summary.respondedAt,
        };
      }),
      total,
    };
  }

  async scoreCounts(
    surveyId: string,
    from: Date,
    to: Date,
  ): Promise<{ month: string; score: number; count: number }[]> {
    const rows = await this.prisma.$queryRaw<{ month: string; score: number; count: number }[]>`
      SELECT to_char(r.responded_at - interval '5 hours', 'YYYY-MM') AS month, r.score::int AS score, count(*)::int AS count
        FROM survey_responses r
       WHERE r.survey_id = ${surveyId}::uuid AND r.score IS NOT NULL
         AND r.responded_at >= ${from} AND r.responded_at <= ${to}
       GROUP BY 1, 2
       ORDER BY 1, 2`;
    return rows;
  }

  async invitationsSent(surveyId: string, from: Date, to: Date): Promise<number> {
    return this.prisma.surveyInvitation.count({
      where: { surveyId, sendStatus: 'sent', createdAt: { gte: from, lte: to } },
    });
  }

  async themeCounts(surveyId: string, from: Date, to: Date): Promise<{ theme: string; count: number }[]> {
    return this.prisma.$queryRaw<{ theme: string; count: number }[]>`
      SELECT t.theme, count(*)::int AS count
        FROM survey_responses r CROSS JOIN LATERAL unnest(r.themes) AS t(theme)
       WHERE r.survey_id = ${surveyId}::uuid AND r.responded_at >= ${from} AND r.responded_at <= ${to}
       GROUP BY t.theme
       ORDER BY count DESC, t.theme`;
  }

  private summary(row: ResponseRow, numbers: Map<string, number>): ResponseSummary {
    const contextId = row.invitation.contextType === 'order' ? row.invitation.contextId : null;
    const type = row.survey.type as SurveyType;
    const score = row.score ?? 0;
    const followUp = row.followUps[0];
    return {
      id: row.id,
      surveyCode: row.survey.code,
      surveyType: type,
      score,
      npsCategory: row.npsCategory as NpsCategory | null,
      comment: row.comment,
      themes: row.themes,
      email: row.invitation.email,
      customerId: row.customerId,
      orderNumber: contextId === null ? null : (numbers.get(contextId) ?? null),
      followUpStatus: followUp === undefined ? null : (followUp.status as FollowUpStatus),
      respondedAt: row.respondedAt,
    };
  }
}

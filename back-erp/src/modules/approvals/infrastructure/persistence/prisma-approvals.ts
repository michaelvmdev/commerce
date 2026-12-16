import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { approvalConditionsSchema } from '@commerce/contracts';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { Prisma } from '../../../../generated/prisma/client';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type ApprovalPolicyView,
  type ApprovalReadModel,
  type ApprovalRequestFilter,
  type ApprovalRequestSummaryView,
  type Page,
} from '../../application/queries';
import { type ApprovalLevel, ApprovalPolicy } from '../../domain/approval-policy';
import {
  ApprovalRequest,
  type ApprovalStatus,
  type ApprovalSystem,
  type SummaryLine,
} from '../../domain/approval-request';
import {
  type ApprovalPolicyRepository,
  type ApprovalRequestRepository,
  type ApproverDirectory,
  type OutboxMessage,
} from '../../domain/repositories';

const levelsSchema = z.array(z.object({ level: z.int().positive(), roles: z.array(z.string()) }));
const summarySchema = z.object({
  title: z.string(),
  lines: z.array(z.object({ label: z.string(), value: z.string() })),
});

const isoDate = (value: Date | null): string | null =>
  value === null ? null : value.toISOString().slice(0, 10);
const toDate = (value: string | null): Date | null =>
  value === null ? null : new Date(`${value}T00:00:00Z`);
const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

function parseLevels(raw: unknown): ApprovalLevel[] {
  return levelsSchema.parse(raw);
}

// ─── Políticas ───────────────────────────────────────────────────────────────

type PolicyRow = Prisma.ApprovalPolicyGetPayload<object>;

function toPolicy(row: PolicyRow): ApprovalPolicy {
  return ApprovalPolicy.restore({
    id: row.id,
    documentType: row.documentType,
    name: row.name,
    conditions: approvalConditionsSchema.parse(row.conditions),
    levels: parseLevels(row.levels),
    requires2fa: row.requires2fa,
    priority: row.priority,
    isActive: row.isActive,
    validFrom: isoDate(row.validFrom),
    validTo: isoDate(row.validTo),
    version: row.version,
  });
}

@Injectable()
export class PrismaApprovalPolicyRepository implements ApprovalPolicyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ApprovalPolicy | null> {
    const row = await this.prisma.approvalPolicy.findUnique({ where: { id } });
    return row && toPolicy(row);
  }

  async findByDocumentType(documentType: string): Promise<ApprovalPolicy[]> {
    const rows = await this.prisma.approvalPolicy.findMany({
      where: { documentType },
      orderBy: { name: 'asc' },
    });
    return rows.map(toPolicy);
  }

  async save(policy: ApprovalPolicy, outbox: readonly OutboxMessage[]): Promise<void> {
    const s = policy.snapshot();
    const data = {
      name: s.name,
      conditions: s.conditions as Prisma.InputJsonValue,
      levels: s.levels as unknown as Prisma.InputJsonValue,
      requires2fa: s.requires2fa,
      priority: s.priority,
      isActive: s.isActive,
      validFrom: toDate(s.validFrom),
      validTo: toDate(s.validTo),
    };
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.approvalPolicy.updateMany({
        where: { id: s.id, version: s.version },
        data: { ...data, version: s.version + 1 },
      });
      if (updated.count === 0) {
        if (s.version > 0 || (await tx.approvalPolicy.count({ where: { id: s.id } })) > 0) {
          throw new ConcurrencyConflictError('ApprovalPolicy', s.id);
        }
        await tx.approvalPolicy.create({ data: { ...data, id: s.id, documentType: s.documentType } });
      }
      await writeOutbox(tx, outbox);
    });
  }
}

// ─── Solicitudes ─────────────────────────────────────────────────────────────

const REQUEST_INCLUDE = {
  requestedBy: { select: { fullName: true } },
  decisions: { orderBy: { level: 'asc' }, include: { decidedBy: { select: { fullName: true } } } },
} as const;
type RequestRow = Prisma.ApprovalRequestGetPayload<{ include: typeof REQUEST_INCLUDE }>;

function toRequest(row: RequestRow): ApprovalRequest {
  const summary = summarySchema.parse(row.summary);
  return ApprovalRequest.restore({
    id: row.id,
    system: row.system as ApprovalSystem,
    documentType: row.documentType,
    documentId: row.documentId,
    documentVersion: row.documentVersion,
    title: summary.title,
    summary: summary.lines,
    amountCents: row.amountCents === null ? null : Number(row.amountCents),
    currency: row.currency as 'PEN' | 'USD' | null,
    discountPercent: row.discountPercent === null ? null : Number(row.discountPercent),
    requestedBy: { userId: row.requestedByUserId, name: row.requestedBy.fullName },
    requestedAt: row.requestedAt,
    policyId: row.policyId,
    policyName: row.policyName,
    levels: parseLevels(row.levels),
    requires2fa: row.requires2fa,
    status: row.status as ApprovalStatus,
    currentLevel: row.currentLevel,
    decisions: row.decisions.map((decision) => ({
      level: decision.level,
      decidedBy: { userId: decision.decidedByUserId, name: decision.decidedBy.fullName },
      decision: decision.decision,
      comment: decision.comment,
      decidedAt: decision.decidedAt,
    })),
    decidedAt: row.decidedAt,
    cancelReason: row.cancelReason,
    version: row.version,
  });
}

@Injectable()
export class PrismaApprovalRequestRepository implements ApprovalRequestRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ApprovalRequest | null> {
    const row = await this.prisma.approvalRequest.findUnique({ where: { id }, include: REQUEST_INCLUDE });
    return row && toRequest(row);
  }

  async findPendingFor(
    system: ApprovalSystem,
    documentType: string,
    documentId: string,
  ): Promise<ApprovalRequest | null> {
    const row = await this.prisma.approvalRequest.findFirst({
      where: { system, documentType, documentId, status: 'pending' },
      include: REQUEST_INCLUDE,
    });
    return row && toRequest(row);
  }

  async save(request: ApprovalRequest, outbox: readonly OutboxMessage[]): Promise<void> {
    const s = request.snapshot();
    const header = {
      status: s.status,
      currentLevel: s.currentLevel,
      decidedAt: s.decidedAt,
      cancelReason: s.cancelReason,
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        const existing = await tx.approvalRequest.findUnique({
          where: { id: s.id },
          select: { version: true, _count: { select: { decisions: true } } },
        });
        if (existing === null) {
          await tx.approvalRequest.create({
            data: {
              ...header,
              id: s.id,
              policyId: s.policyId,
              policyName: s.policyName,
              system: s.system,
              documentType: s.documentType,
              documentId: s.documentId,
              documentVersion: s.documentVersion,
              summary: {
                title: s.title,
                lines: s.summary as SummaryLine[],
              } as unknown as Prisma.InputJsonValue,
              amountCents: s.amountCents === null ? null : BigInt(s.amountCents),
              currency: s.currency,
              discountPercent: s.discountPercent,
              requestedByUserId: s.requestedBy.userId,
              requestedAt: s.requestedAt,
              levels: s.levels as unknown as Prisma.InputJsonValue,
              requires2fa: s.requires2fa,
            },
          });
        } else {
          if (existing.version !== s.version) throw new ConcurrencyConflictError('ApprovalRequest', s.id);
          // Las decisiones nuevas van ANTES de mover el nivel: el trigger exige que la solicitud
          // siga pendiente y en el nivel de la decisión.
          const fresh = s.decisions.slice(existing._count.decisions);
          for (const decision of fresh) {
            await tx.approvalDecision.create({
              data: {
                requestId: s.id,
                level: decision.level,
                decidedByUserId: decision.decidedBy.userId,
                decision: decision.decision,
                comment: decision.comment,
                decidedAt: decision.decidedAt,
              },
            });
          }
          const updated = await tx.approvalRequest.updateMany({
            where: { id: s.id, version: s.version },
            data: { ...header, version: s.version + 1 },
          });
          if (updated.count === 0) throw new ConcurrencyConflictError('ApprovalRequest', s.id);
        }
        await writeOutbox(tx, outbox);
      });
    } catch (error) {
      // Clave primaria repetida o una segunda solicitud pendiente del mismo documento.
      if (isUniqueViolation(error)) throw new ConcurrencyConflictError('ApprovalRequest', s.id);
      throw error;
    }
  }
}

// ─── Directorio de aprobadores (iam) ────────────────────────────────────────

@Injectable()
export class PrismaApproverDirectory implements ApproverDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async rolesOf(userId: string): Promise<string[] | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, roles: { select: { role: { select: { code: true } } } } },
    });
    if (user === null || user.status !== 'active') return null;
    return user.roles.map((assignment) => assignment.role.code).sort();
  }
}

// ─── Lecturas ────────────────────────────────────────────────────────────────

interface SummaryRow {
  id: string;
  system: string;
  document_type: string;
  document_id: string;
  title: string | null;
  amount_cents: bigint | null;
  currency: string | null;
  discount_percent: Prisma.Decimal | null;
  status: ApprovalStatus;
  current_level: number;
  level_count: number;
  requested_by_user_id: string;
  requester_name: string;
  requested_at: Date;
  decided_at: Date | null;
}

@Injectable()
export class PrismaApprovalReadModel implements ApprovalReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async listRequests(filter: ApprovalRequestFilter): Promise<Page<ApprovalRequestSummaryView>> {
    const conditions: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (filter.status !== undefined)
      conditions.push(Prisma.sql`r.status = ${filter.status}::approval_status`);
    if (filter.documentType !== undefined)
      conditions.push(Prisma.sql`r.document_type = ${filter.documentType}`);
    if (filter.system !== undefined) conditions.push(Prisma.sql`r.system = ${filter.system}`);
    if (filter.requestedBy !== undefined) {
      conditions.push(Prisma.sql`r.requested_by_user_id = ${filter.requestedBy}::uuid`);
    }
    const decider = filter.decidableBy;
    if (decider !== undefined) {
      // Pendiente, no la pidió, tiene un rol del nivel actual y no decidió otro nivel.
      conditions.push(Prisma.sql`r.status = 'pending'
        AND r.requested_by_user_id <> ${decider.userId}::uuid
        AND (r.levels -> (r.current_level - 1) -> 'roles') ?| ${[...decider.roles]}::text[]
        AND NOT EXISTS (SELECT 1 FROM approval_decisions d
                         WHERE d.request_id = r.id AND d.decided_by_user_id = ${decider.userId}::uuid)`);
    }
    const where = Prisma.join(conditions, ' AND ');
    // La bandeja muestra primero lo más antiguo (lo que más espera); el resto, lo más reciente.
    const order =
      decider === undefined ? Prisma.sql`r.requested_at DESC, r.id DESC` : Prisma.sql`r.requested_at, r.id`;
    const [rows, counted] = await Promise.all([
      this.prisma.$queryRaw<SummaryRow[]>`
        SELECT r.id, r.system, r.document_type, r.document_id, r.summary ->> 'title' AS title,
               r.amount_cents, r.currency, r.discount_percent, r.status, r.current_level,
               jsonb_array_length(r.levels)::int AS level_count, r.requested_by_user_id,
               u.full_name AS requester_name, r.requested_at, r.decided_at
          FROM approval_requests r
          JOIN users u ON u.id = r.requested_by_user_id
         WHERE ${where}
         ORDER BY ${order}
         LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
      this.prisma.$queryRaw<{ total: bigint }[]>`
        SELECT count(*) AS total FROM approval_requests r WHERE ${where}`,
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        system: row.system as ApprovalSystem,
        documentType: row.document_type,
        documentId: row.document_id,
        title: row.title ?? '',
        amountCents: row.amount_cents === null ? null : Number(row.amount_cents),
        currency: row.currency,
        discountPercent: row.discount_percent === null ? null : Number(row.discount_percent),
        status: row.status,
        currentLevel: row.current_level,
        levelCount: row.level_count,
        requestedBy: { userId: row.requested_by_user_id, name: row.requester_name },
        requestedAt: row.requested_at,
        decidedAt: row.decided_at,
      })),
      page: filter.page,
      pageSize: filter.pageSize,
      total: Number(counted[0]?.total ?? 0),
    };
  }

  async listPolicies(documentType?: string): Promise<ApprovalPolicyView[]> {
    const rows = await this.prisma.approvalPolicy.findMany({
      where: documentType === undefined ? {} : { documentType },
      orderBy: [{ documentType: 'asc' }, { priority: 'desc' }, { name: 'asc' }],
    });
    return rows.map((row) => toPolicy(row).snapshot());
  }
}

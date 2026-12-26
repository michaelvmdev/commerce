import { Injectable } from '@nestjs/common';
import { isSupportSlaTargets } from '@commerce/contracts';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { isWorkingSchedule } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { effectiveSyncedValue } from '../../../../shared/infrastructure/prisma/prisma-store-policies';
import {
  type CustomerContact,
  type CustomerTicketSummary,
  DuplicateInboundEmailError,
  type EmailStatus,
  type InboundEmailLog,
  type InboundEmailRecord,
  type MessageView,
  type MetricRows,
  type MetricTicketRow,
  type OrderRef,
  type RelatedTicket,
  type SupportDirectory,
  type SupportPolicies,
  type SupportQueries,
  type TicketFilter,
  type TicketOrder,
  type TicketRepository,
  type TicketSummary,
} from '../../application/ports';
import { DEFAULT_SLA_POLICY, DUE_SOON_MS, type SlaPolicy, slaState } from '../../domain/sla';
import {
  type MessageAuthor,
  type MessageChannel,
  type MessageKind,
  type NewTicketMessage,
  parseTicketCode,
  SupportTicket,
  type TicketCategory,
  type TicketChannel,
  type TicketEvent,
  type TicketPriority,
  type TicketProps,
  type TicketStatus,
  ticketCode,
} from '../../domain/ticket';

type TicketRow = Prisma.SupportTicketGetPayload<object>;

function policyOf(value: unknown): SlaPolicy {
  if (value !== null && typeof value === 'object') {
    const { schedule, targets } = value as Record<string, unknown>;
    if (isWorkingSchedule(schedule) && isSupportSlaTargets(targets)) return { schedule, targets };
  }
  return DEFAULT_SLA_POLICY;
}

function toProps(row: TicketRow): TicketProps {
  return {
    id: row.id,
    number: Number(row.number),
    channel: row.channel as TicketChannel,
    status: row.status as TicketStatus,
    category: row.category as TicketCategory,
    priority: row.priority as TicketPriority,
    subject: row.subject,
    requester: { customerId: row.customerId, name: row.requesterName, email: row.requesterEmail },
    orderId: row.orderId,
    assigneeStaffId: row.assigneeStaffId,
    assigneeName: row.assigneeName,
    createdByStaffId: row.createdByStaffId,
    previousTicketId: row.previousTicketId,
    slaPolicy: policyOf(row.slaPolicy),
    firstResponseDueAt: row.firstResponseDueAt,
    resolutionDueAt: row.resolutionDueAt,
    firstRespondedAt: row.firstRespondedAt,
    pendingSince: row.pendingSince,
    pausedMinutes: row.pausedMinutes,
    solvedAt: row.solvedAt,
    closedAt: row.closedAt,
    lastCustomerMessageAt: row.lastCustomerMessageAt,
    lastStaffMessageAt: row.lastStaffMessageAt,
    createdAt: row.createdAt,
    version: row.version,
  };
}

function mutableColumns(p: TicketProps) {
  return {
    status: p.status,
    category: p.category,
    priority: p.priority,
    subject: p.subject,
    customerId: p.requester.customerId,
    requesterName: p.requester.name,
    requesterEmail: p.requester.email,
    orderId: p.orderId,
    assigneeStaffId: p.assigneeStaffId,
    assigneeName: p.assigneeName,
    firstResponseDueAt: p.firstResponseDueAt,
    resolutionDueAt: p.resolutionDueAt,
    firstRespondedAt: p.firstRespondedAt,
    pendingSince: p.pendingSince,
    pausedMinutes: p.pausedMinutes,
    solvedAt: p.solvedAt,
    closedAt: p.closedAt,
    lastCustomerMessageAt: p.lastCustomerMessageAt,
    lastStaffMessageAt: p.lastStaffMessageAt,
  };
}

function messageRow(ticketId: string, m: NewTicketMessage): Prisma.SupportMessageCreateManyInput {
  return {
    id: m.id,
    ticketId,
    kind: m.kind,
    authorKind: m.authorKind,
    authorName: m.authorName.slice(0, 200),
    staffId: m.staffId,
    channel: m.channel,
    body: m.body,
    event: m.event === null ? Prisma.DbNull : (m.event as unknown as Prisma.InputJsonValue),
    inboundEmailId: m.inboundEmailId,
    createdAt: m.createdAt,
  };
}

function inboundRow(row: InboundEmailRecord): Prisma.SupportInboundEmailCreateManyInput {
  return {
    id: row.id,
    provider: row.provider,
    providerEmailId: row.providerEmailId,
    fromAddress: row.fromAddress,
    toAddresses: [...row.toAddresses],
    subject: row.subject,
    status: row.status,
    reason: row.reason,
    ticketId: row.ticketId,
    receivedAt: row.receivedAt,
  };
}

async function insertInbound(tx: Prisma.TransactionClient, row: InboundEmailRecord): Promise<void> {
  const { count } = await tx.supportInboundEmail.createMany({
    data: [inboundRow(row)],
    skipDuplicates: true,
  });
  if (count === 0) throw new DuplicateInboundEmailError(row.providerEmailId);
}

@Injectable()
export class PrismaTicketRepository implements TicketRepository {
  constructor(private readonly prisma: PrismaService) {}

  async nextNumber(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<
      { n: bigint }[]
    >`SELECT nextval('support_tickets_number_seq') AS n`;
    return Number(row!.n);
  }

  async findById(id: string): Promise<SupportTicket | null> {
    const row = await this.prisma.supportTicket.findUnique({ where: { id } });
    return row === null ? null : SupportTicket.restore(toProps(row));
  }

  async findByNumber(number: number): Promise<SupportTicket | null> {
    const row = await this.prisma.supportTicket.findUnique({ where: { number: BigInt(number) } });
    return row === null ? null : SupportTicket.restore(toProps(row));
  }

  async create(ticket: SupportTicket, inbound?: InboundEmailRecord): Promise<void> {
    const p = ticket.snapshot;
    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicket.create({
        data: {
          id: p.id,
          number: BigInt(p.number),
          channel: p.channel,
          createdByStaffId: p.createdByStaffId,
          previousTicketId: p.previousTicketId,
          slaPolicy: p.slaPolicy as unknown as Prisma.InputJsonValue,
          createdAt: p.createdAt,
          updatedAt: p.createdAt,
          version: 0,
          ...mutableColumns(p),
        },
      });
      if (inbound !== undefined) await insertInbound(tx, inbound);
      await tx.supportMessage.createMany({ data: ticket.newMessages.map((m) => messageRow(p.id, m)) });
    });
    ticket.persisted(0);
  }

  async save(ticket: SupportTicket, expectedVersion: number, inbound?: InboundEmailRecord): Promise<void> {
    const p = ticket.snapshot;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.supportTicket.updateMany({
        where: { id: p.id, version: expectedVersion },
        data: { ...mutableColumns(p), version: expectedVersion + 1 },
      });
      if (updated.count === 0) throw new ConcurrencyConflictError('SupportTicket', p.id);
      if (inbound !== undefined) await insertInbound(tx, inbound);
      if (ticket.newMessages.length > 0) {
        await tx.supportMessage.createMany({ data: ticket.newMessages.map((m) => messageRow(p.id, m)) });
      }
    });
    ticket.persisted(expectedVersion + 1);
  }

  async recordEmail(messageId: string, status: EmailStatus, notificationLogId: string | null): Promise<void> {
    await this.prisma.supportMessage.update({
      where: { id: messageId },
      data: { emailStatus: status, notificationLogId },
    });
  }

  async solvedBefore(cutoff: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.supportTicket.findMany({
      where: { status: 'solved', solvedAt: { lte: cutoff } },
      orderBy: { solvedAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
}

@Injectable()
export class PrismaInboundEmailLog implements InboundEmailLog {
  constructor(private readonly prisma: PrismaService) {}

  async exists(provider: 'resend', providerEmailId: string): Promise<boolean> {
    const row = await this.prisma.supportInboundEmail.findUnique({
      where: { provider_providerEmailId: { provider, providerEmailId } },
      select: { id: true },
    });
    return row !== null;
  }

  async record(row: InboundEmailRecord): Promise<void> {
    await this.prisma.supportInboundEmail.createMany({ data: [inboundRow(row)], skipDuplicates: true });
  }
}

const contact = (row: {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  emailVerifiedAt: Date | null;
  status: string;
}): CustomerContact => ({
  id: row.id,
  name: `${row.firstName} ${row.lastName}`.replace(/\s+/g, ' ').trim() || row.email,
  email: row.email,
  emailVerified: row.emailVerifiedAt !== null,
  active: row.status === 'active',
});

const contactSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  emailVerifiedAt: true,
  status: true,
} as const;

@Injectable()
export class PrismaSupportDirectory implements SupportDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async customer(customerId: string): Promise<CustomerContact | null> {
    const row = await this.prisma.customer.findUnique({ where: { id: customerId }, select: contactSelect });
    return row === null ? null : contact(row);
  }

  async verifiedCustomerByEmail(email: string): Promise<CustomerContact | null> {
    const row = await this.prisma.customer.findUnique({
      where: { email: email.toLowerCase() },
      select: contactSelect,
    });
    if (row === null) return null;
    const found = contact(row);
    return found.active && found.emailVerified ? found : null;
  }

  async order(orderId: string): Promise<OrderRef | null> {
    const row = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, number: true, customerId: true, email: true },
    });
    return row === null ? null : { ...row, number: Number(row.number) };
  }
}

@Injectable()
export class PrismaSupportPolicies implements SupportPolicies {
  constructor(private readonly prisma: PrismaService) {}

  async policyAt(at: Date): Promise<SlaPolicy> {
    const [schedule, targets] = await Promise.all([
      effectiveSyncedValue(this.prisma, 'support_business_hours', at),
      effectiveSyncedValue(this.prisma, 'support_sla_targets', at),
    ]);
    return {
      schedule: isWorkingSchedule(schedule) ? schedule : DEFAULT_SLA_POLICY.schedule,
      targets: isSupportSlaTargets(targets) ? targets : DEFAULT_SLA_POLICY.targets,
    };
  }
}

// ─── Consultas ────────────────────────────────────────────────────────────────

const summaryInclude = { order: { select: { number: true } } } as const;
type SummaryRow = Prisma.SupportTicketGetPayload<{ include: typeof summaryInclude }>;

function toSummary(row: SummaryRow, now: Date): TicketSummary {
  return {
    id: row.id,
    number: Number(row.number),
    code: ticketCode(Number(row.number)),
    channel: row.channel as TicketChannel,
    status: row.status as TicketStatus,
    category: row.category as TicketCategory,
    priority: row.priority as TicketPriority,
    subject: row.subject,
    requesterName: row.requesterName,
    requesterEmail: row.requesterEmail,
    customerId: row.customerId,
    orderNumber: row.order === null ? null : Number(row.order.number),
    assigneeName: row.assigneeName,
    assigneeStaffId: row.assigneeStaffId,
    firstResponse: {
      dueAt: row.firstResponseDueAt,
      state: slaState(row.firstResponseDueAt, row.firstRespondedAt, now),
    },
    resolution: {
      dueAt: row.resolutionDueAt,
      state: slaState(row.resolutionDueAt, row.solvedAt, now, row.status === 'pending'),
    },
    lastCustomerMessageAt: row.lastCustomerMessageAt,
    lastStaffMessageAt: row.lastStaffMessageAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function metricRow(row: TicketRow): MetricTicketRow {
  return {
    createdAt: row.createdAt,
    channel: row.channel as TicketChannel,
    category: row.category as TicketCategory,
    slaPolicy: policyOf(row.slaPolicy),
    firstResponseDueAt: row.firstResponseDueAt,
    firstRespondedAt: row.firstRespondedAt,
    resolutionDueAt: row.resolutionDueAt,
    solvedAt: row.solvedAt,
  };
}

@Injectable()
export class PrismaSupportQueries implements SupportQueries {
  constructor(private readonly prisma: PrismaService) {}

  async tickets(filter: TicketFilter, now: Date): Promise<{ items: TicketSummary[]; total: number }> {
    const conditions: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (filter.status === 'active') conditions.push(Prisma.sql`t.status IN ('open', 'pending')`);
    else if (filter.status !== null) conditions.push(Prisma.sql`t.status = ${filter.status}`);
    if (filter.priority !== null) conditions.push(Prisma.sql`t.priority = ${filter.priority}`);
    if (filter.category !== null) conditions.push(Prisma.sql`t.category = ${filter.category}`);
    if (filter.channel !== null) conditions.push(Prisma.sql`t.channel = ${filter.channel}`);
    if (filter.assignee?.kind === 'unassigned') conditions.push(Prisma.sql`t.assignee_staff_id IS NULL`);
    if (filter.assignee?.kind === 'staff') {
      conditions.push(Prisma.sql`t.assignee_staff_id = ${filter.assignee.staffId}::uuid`);
    }
    const soon = new Date(now.getTime() + DUE_SOON_MS);
    if (filter.deadline === 'overdue') {
      conditions.push(Prisma.sql`t.status = 'open' AND (
        (t.first_responded_at IS NULL AND t.first_response_due_at < ${now}) OR t.resolution_due_at < ${now})`);
    } else if (filter.deadline === 'due_soon') {
      conditions.push(Prisma.sql`t.status = 'open' AND (
        (t.first_responded_at IS NULL AND t.first_response_due_at BETWEEN ${now} AND ${soon})
        OR t.resolution_due_at BETWEEN ${now} AND ${soon})`);
    }
    if (filter.q !== null && filter.q.trim() !== '') {
      const q = filter.q.trim();
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const number = parseTicketCode(q);
      const orderNumber = /^#?\d{1,12}$/.test(q) ? BigInt(q.replace('#', '')) : null;
      conditions.push(Prisma.sql`(
        t.requester_email ILIKE ${like} OR t.requester_name ILIKE ${like} OR t.subject ILIKE ${like}
        ${number === null ? Prisma.empty : Prisma.sql`OR t.number = ${BigInt(number)}`}
        ${orderNumber === null ? Prisma.empty : Prisma.sql`OR o.number = ${orderNumber}`})`);
    }
    const where = Prisma.join(conditions, ' AND ');
    const [ids, [count]] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT t.id FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id
        WHERE ${where}
        ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'pending' THEN 1 WHEN 'solved' THEN 2 ELSE 3 END,
          CASE WHEN t.status = 'open' THEN LEAST(
            CASE WHEN t.first_responded_at IS NULL THEN t.first_response_due_at END, t.resolution_due_at) END
            ASC NULLS LAST,
          t.updated_at DESC, t.id
        LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
      this.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE ${where}`,
    ]);
    const rows = await this.prisma.supportTicket.findMany({
      where: { id: { in: ids.map((row) => row.id) } },
      include: summaryInclude,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      items: ids.flatMap((row) => {
        const found = byId.get(row.id);
        return found === undefined ? [] : [toSummary(found, now)];
      }),
      total: count?.n ?? 0,
    };
  }

  async messages(ticketId: string, includeInternal: boolean): Promise<MessageView[]> {
    const rows = await this.prisma.supportMessage.findMany({
      where: { ticketId, ...(includeInternal ? {} : { kind: 'message' }) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind as MessageKind,
      authorKind: row.authorKind as MessageAuthor,
      authorName: row.authorName,
      staffId: row.staffId,
      channel: row.channel as MessageChannel,
      body: row.body,
      event: (row.event ?? null) as TicketEvent | null,
      emailStatus: row.emailStatus as EmailStatus | null,
      redacted: row.redactedAt !== null,
      createdAt: row.createdAt,
    }));
  }

  async order(orderId: string): Promise<TicketOrder | null> {
    const row = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        number: true,
        status: true,
        paymentStatus: true,
        fulfillmentStatus: true,
        totalCents: true,
        placedAt: true,
      },
    });
    return row === null ? null : { ...row, number: Number(row.number), totalCents: Number(row.totalCents) };
  }

  async related(ticket: { id: string; customerId: string | null; email: string }): Promise<RelatedTicket[]> {
    const rows = await this.prisma.supportTicket.findMany({
      where: {
        id: { not: ticket.id },
        OR: [
          { requesterEmail: ticket.email },
          ...(ticket.customerId === null ? [] : [{ customerId: ticket.customerId }]),
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, number: true, subject: true, status: true, createdAt: true },
    });
    return rows.map((row) => ({
      id: row.id,
      code: ticketCode(Number(row.number)),
      subject: row.subject,
      status: row.status as TicketStatus,
      createdAt: row.createdAt,
    }));
  }

  async customerTickets(
    customerId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: CustomerTicketSummary[]; total: number }> {
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.supportTicket.findMany({
        where: { customerId },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: summaryInclude,
      }),
      this.prisma.supportTicket.count({ where: { customerId } }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: ticketCode(Number(row.number)),
        subject: row.subject,
        category: row.category as TicketCategory,
        status: row.status as TicketStatus,
        orderNumber: row.order === null ? null : Number(row.order.number),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
      total,
    };
  }

  async metricRows(from: Date, to: Date): Promise<MetricRows> {
    const range = { gte: from, lt: to };
    const [created, firstResponded, solved] = await Promise.all([
      this.prisma.supportTicket.findMany({ where: { createdAt: range } }),
      this.prisma.supportTicket.findMany({ where: { firstRespondedAt: range } }),
      this.prisma.supportTicket.findMany({ where: { solvedAt: range } }),
    ]);
    return {
      created: created.map(metricRow),
      firstResponded: firstResponded.map(metricRow),
      solved: solved.map(metricRow),
    };
  }
}

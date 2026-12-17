import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type ComplaintAssignees,
  type ComplaintCaseFilter,
  type ComplaintCaseQueries,
  type ComplaintCaseRepository,
  type ComplaintCaseRow,
} from '../../application/ports';
import {
  type ActionKind,
  type CaseAction,
  type CaseStatus,
  ComplaintCase,
  type ComplaintKind,
  type FiledSheet,
  type StaffRef,
} from '../../domain/complaint-case';

const MANAGE = 'erp:complaints.manage';

const caseInclude = {
  assignedTo: { select: { id: true, fullName: true } },
  actions: {
    include: { performedBy: { select: { id: true, fullName: true } } },
    orderBy: [{ performedAt: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.ComplaintCaseInclude;

type CaseRow = Prisma.ComplaintCaseGetPayload<{ include: typeof caseInclude }>;

const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (date: Date) => date.toISOString().slice(0, 10);
const staffOf = (user: { id: string; fullName: string } | null): StaffRef | null =>
  user === null ? null : { userId: user.id, name: user.fullName };

function toDomain(row: CaseRow): ComplaintCase {
  const sheet: FiledSheet = {
    complaintId: row.externalComplaintId,
    code: row.code,
    kind: row.kind as ComplaintKind,
    consumer: {
      name: row.consumerName,
      email: row.consumerEmail,
      documentType: row.consumerDocumentType as FiledSheet['consumer']['documentType'],
      documentNumber: row.consumerDocumentNumber,
      phone: row.consumerPhone,
      isMinor: row.isMinor,
    },
    good: {
      type: row.goodType as FiledSheet['good']['type'],
      description: row.goodDescription,
      amountClaimedCents: row.amountClaimedCents === null ? null : Number(row.amountClaimedCents),
      orderNumber: row.orderNumber,
      orderId: row.externalOrderId,
    },
    detail: row.detail,
    consumerRequest: row.consumerRequest,
    responseChannel: row.responseChannel as FiledSheet['responseChannel'],
    filedAt: row.filedAt,
    dueOn: toIso(row.dueAt),
  };
  const actions: CaseAction[] = row.actions.map((action) => ({
    id: action.id,
    kind: action.action as ActionKind,
    note: action.note,
    by: staffOf(action.performedBy),
    at: action.performedAt,
  }));
  return ComplaintCase.restore({
    id: row.id,
    sheet,
    status: row.status as CaseStatus,
    sourceVersion: row.sourceVersion,
    response: row.response,
    respondedAt: row.respondedAt,
    closedAt: row.closedAt,
    assignee: staffOf(row.assignedTo),
    assignedAt: row.assignedAt,
    actions,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

const actionData = (caseId: string, action: CaseAction): Prisma.ComplaintActionCreateManyInput => ({
  id: action.id,
  caseId,
  action: action.kind,
  note: action.note,
  performedByUserId: action.by?.userId ?? null,
  performedAt: action.at,
});

@Injectable()
export class PrismaComplaintCaseRepository implements ComplaintCaseRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ComplaintCase | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const row = await this.prisma.complaintCase.findUnique({ where: { id }, include: caseInclude });
    return row === null ? null : toDomain(row);
  }

  async findByExternal(externalComplaintId: string): Promise<ComplaintCase | null> {
    const row = await this.prisma.complaintCase.findUnique({
      where: { externalComplaintId },
      include: caseInclude,
    });
    return row === null ? null : toDomain(row);
  }

  async create(complaintCase: ComplaintCase): Promise<boolean> {
    const s = complaintCase.snapshot();
    const { sheet } = s;
    try {
      await this.prisma.complaintCase.create({
        data: {
          id: s.id,
          externalComplaintId: sheet.complaintId,
          code: sheet.code,
          kind: sheet.kind,
          consumerName: sheet.consumer.name,
          consumerEmail: sheet.consumer.email,
          consumerDocumentType: sheet.consumer.documentType,
          consumerDocumentNumber: sheet.consumer.documentNumber,
          consumerPhone: sheet.consumer.phone,
          isMinor: sheet.consumer.isMinor,
          goodType: sheet.good.type,
          goodDescription: sheet.good.description,
          amountClaimedCents:
            sheet.good.amountClaimedCents === null ? null : BigInt(sheet.good.amountClaimedCents),
          orderNumber: sheet.good.orderNumber,
          externalOrderId: sheet.good.orderId,
          detail: sheet.detail,
          consumerRequest: sheet.consumerRequest,
          responseChannel: sheet.responseChannel,
          filedAt: sheet.filedAt,
          dueAt: toDate(sheet.dueOn),
          status: s.status,
          sourceVersion: s.sourceVersion,
          version: s.version,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        },
      });
      complaintCase.pullNewActions();
      return true;
    } catch (error) {
      // Dos entregas del mismo evento a la vez: la segunda choca con el índice único.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }

  async save(complaintCase: ComplaintCase, expectedVersion: number): Promise<void> {
    const s = complaintCase.snapshot();
    const actions = complaintCase.pullNewActions();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.complaintCase.updateMany({
        where: { id: s.id, version: expectedVersion },
        data: {
          status: s.status,
          sourceVersion: s.sourceVersion,
          response: s.response,
          respondedAt: s.respondedAt,
          closedAt: s.closedAt,
          assignedToUserId: s.assignee?.userId ?? null,
          assignedAt: s.assignedAt,
          version: { increment: 1 },
          updatedAt: s.updatedAt,
        },
      });
      if (count === 0) throw new ConcurrencyConflictError('ComplaintCase', s.id);
      if (actions.length > 0) {
        await tx.complaintAction.createMany({ data: actions.map((action) => actionData(s.id, action)) });
      }
    });
    complaintCase.persistedAs(expectedVersion + 1);
  }
}

@Injectable()
export class PrismaComplaintAssignees implements ComplaintAssignees {
  constructor(private readonly prisma: PrismaService) {}

  async find(userId: string): Promise<StaffRef | null> {
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
    const user = await this.prisma.user.findFirst({
      where: {
        id: userId,
        status: 'active',
        roles: { some: { role: { permissions: { some: { permissionCode: MANAGE } } } } },
      },
      select: { id: true, fullName: true },
    });
    return staffOf(user);
  }
}

@Injectable()
export class PrismaComplaintCaseQueries implements ComplaintCaseQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: ComplaintCaseFilter): Promise<{ items: ComplaintCaseRow[]; total: number }> {
    const and: Prisma.ComplaintCaseWhereInput[] = [];
    if (filter.status !== null) and.push({ status: filter.status });
    if (filter.kind !== null) and.push({ kind: filter.kind });
    if (filter.assignee.kind === 'unassigned') and.push({ assignedToUserId: null });
    if (filter.assignee.kind === 'user') and.push({ assignedToUserId: filter.assignee.userId });
    if (filter.dueBetween !== null) {
      const { from, to } = filter.dueBetween;
      and.push({
        status: { in: ['open', 'in_progress'] },
        dueAt: { ...(from === null ? {} : { gte: toDate(from) }), lte: toDate(to) },
      });
    }
    if (filter.q !== null) {
      const q = filter.q.trim();
      and.push({
        OR: [
          { code: { contains: q } },
          { consumerName: { contains: q, mode: 'insensitive' } },
          { consumerEmail: { contains: q, mode: 'insensitive' } },
          { consumerDocumentNumber: q },
          { orderNumber: { contains: q.replace(/^#/, '') } },
        ],
      });
    }
    const where: Prisma.ComplaintCaseWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.complaintCase.findMany({
        where,
        // Sin responder primero (por vencimiento), luego las respondidas más recientes.
        orderBy: [{ respondedAt: { sort: 'desc', nulls: 'first' } }, { dueAt: 'asc' }, { code: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          assignedTo: { select: { id: true, fullName: true } },
          actions: { select: { performedAt: true }, orderBy: { performedAt: 'desc' }, take: 1 },
          _count: { select: { actions: true } },
        },
      }),
      this.prisma.complaintCase.count({ where }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        kind: row.kind as ComplaintKind,
        status: row.status as CaseStatus,
        consumerName: row.consumerName,
        orderNumber: row.orderNumber,
        filedAt: row.filedAt,
        dueOn: toIso(row.dueAt),
        respondedAt: row.respondedAt,
        assignee: staffOf(row.assignedTo),
        actions: row._count.actions,
        lastActionAt: row.actions[0]?.performedAt ?? null,
      })),
    };
  }
}

import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';

import { type Prisma } from '../../../../generated/prisma/client';
import { type OutboxMessage } from '../../../../shared/application/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type ComplaintListFilter,
  type ComplaintQueries,
  type ComplaintRepository,
  type ComplaintSummaryRow,
  type ProviderIdentity,
} from '../../application/ports';
import { Complaint, type ComplaintProps } from '../../domain/complaint';

type ComplaintRow = Prisma.ComplaintGetPayload<object>;

const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (date: Date) => date.toISOString().slice(0, 10);

function toDomain(row: ComplaintRow): Complaint {
  return Complaint.restore({
    id: row.id,
    year: row.year,
    sequence: row.sequence,
    code: row.code,
    sheet: {
      kind: row.kind,
      consumer: {
        name: row.consumerName,
        documentType: row.consumerDocumentType as ComplaintProps['sheet']['consumer']['documentType'],
        documentNumber: row.consumerDocumentNumber,
        address: row.consumerAddress,
        phone: row.consumerPhone,
        email: row.consumerEmail,
        isMinor: row.isMinor,
        guardianName: row.guardianName,
      },
      good: {
        type: row.goodType as ComplaintProps['sheet']['good']['type'],
        description: row.goodDescription,
        amountClaimedCents: row.amountClaimedCents === null ? null : Number(row.amountClaimedCents),
        orderNumber: row.orderNumber,
      },
      detail: row.detail,
      consumerRequest: row.consumerRequest,
      responseChannel: row.responseChannel as ComplaintProps['sheet']['responseChannel'],
    },
    orderId: row.orderId,
    status: row.status,
    filedAt: row.filedAt,
    dueOn: toIso(row.dueAt),
    acknowledgmentSentAt: row.acknowledgmentSentAt,
    response: row.response,
    respondedAt: row.respondedAt,
    respondedByStaffId: row.respondedByStaffId,
    responseSentAt: row.responseSentAt,
    closedAt: row.closedAt,
    ip: row.ip,
    userAgent: row.userAgent,
    version: row.version,
  });
}

/** Libro de Reclamaciones en `complaints`; correlativo en `complaint_counters` (fila bloqueada). */
@Injectable()
export class PrismaComplaintRepository implements ComplaintRepository {
  constructor(private readonly prisma: PrismaService) {}

  file(
    year: number,
    build: (sequence: number) => Complaint,
    event: (complaint: Complaint) => OutboxMessage,
  ): Promise<Complaint> {
    return this.prisma.$transaction(async (tx) => {
      // El UPSERT bloquea la fila del año hasta el COMMIT: dos registros a la vez se ordenan y,
      // si la transacción falla, el número vuelve atrás (sin huecos).
      const [counter] = await tx.$queryRaw<{ last_sequence: number }[]>`
        INSERT INTO complaint_counters (year, last_sequence) VALUES (${year}::smallint, 1)
        ON CONFLICT (year) DO UPDATE SET last_sequence = complaint_counters.last_sequence + 1
        RETURNING last_sequence`;
      const complaint = build(counter!.last_sequence);
      const p = complaint.snapshot;
      const { consumer, good } = p.sheet;
      await tx.complaint.create({
        data: {
          id: p.id,
          year: p.year,
          sequence: p.sequence,
          code: p.code,
          kind: p.sheet.kind,
          status: p.status,
          consumerName: consumer.name,
          consumerDocumentType: consumer.documentType,
          consumerDocumentNumber: consumer.documentNumber,
          consumerAddress: consumer.address,
          consumerPhone: consumer.phone,
          consumerEmail: consumer.email,
          isMinor: consumer.isMinor,
          guardianName: consumer.guardianName,
          goodType: good.type,
          goodDescription: good.description,
          amountClaimedCents: good.amountClaimedCents === null ? null : BigInt(good.amountClaimedCents),
          orderNumber: good.orderNumber,
          orderId: p.orderId,
          detail: p.sheet.detail,
          consumerRequest: p.sheet.consumerRequest,
          responseChannel: p.sheet.responseChannel,
          filedAt: p.filedAt,
          dueAt: toDate(p.dueOn),
          ip: p.ip,
          userAgent: p.userAgent,
          version: p.version,
        },
      });
      await writeOutbox(tx, event(complaint));
      return complaint;
    });
  }

  async findById(id: string): Promise<Complaint | null> {
    const row = await this.prisma.complaint.findUnique({ where: { id } });
    return row === null ? null : toDomain(row);
  }

  async findByCode(code: string): Promise<Complaint | null> {
    const row = await this.prisma.complaint.findUnique({ where: { code } });
    return row === null ? null : toDomain(row);
  }

  /** Solo cambia lo que gestiona la tienda: lo declarado es inmutable (trigger en la BD). */
  async save(
    complaint: Complaint,
    expectedVersion: number,
    event?: (saved: Complaint) => OutboxMessage,
  ): Promise<void> {
    const p = complaint.snapshot;
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.complaint.updateMany({
        where: { id: p.id, version: expectedVersion },
        data: {
          status: p.status,
          acknowledgmentSentAt: p.acknowledgmentSentAt,
          response: p.response,
          respondedAt: p.respondedAt,
          respondedByStaffId: p.respondedByStaffId,
          responseSentAt: p.responseSentAt,
          closedAt: p.closedAt,
          version: { increment: 1 },
        },
      });
      if (count === 0) throw new ConcurrencyConflictError('Complaint', p.id);
      complaint.persistedAs(expectedVersion + 1);
      if (event !== undefined) await writeOutbox(tx, event(complaint));
    });
  }
}

async function writeOutbox(tx: Prisma.TransactionClient, message: OutboxMessage): Promise<void> {
  await tx.outboxEvent.create({
    data: {
      id: message.eventId,
      aggregateType: message.aggregateType,
      aggregateId: message.aggregateId,
      eventType: message.eventType,
      eventVersion: message.eventVersion,
      payload: message.payload as Prisma.InputJsonValue,
      occurredAt: message.occurredAt,
    },
  });
}

@Injectable()
export class PrismaComplaintQueries implements ComplaintQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: ComplaintListFilter): Promise<{ items: ComplaintSummaryRow[]; total: number }> {
    const and: Prisma.ComplaintWhereInput[] = [];
    if (filter.status !== null) and.push({ status: filter.status });
    if (filter.kind !== null) and.push({ kind: filter.kind });
    if (filter.q !== null) {
      and.push({
        OR: [
          { code: { contains: filter.q } },
          { consumerEmail: { contains: filter.q, mode: 'insensitive' } },
          { consumerName: { contains: filter.q, mode: 'insensitive' } },
        ],
      });
    }
    if (filter.dueBetween !== null) {
      const { from, to } = filter.dueBetween;
      and.push({
        status: { in: ['filed', 'in_review'] },
        dueAt: { ...(from === null ? {} : { gte: toDate(from) }), lte: toDate(to) },
      });
    }
    const where: Prisma.ComplaintWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.complaint.findMany({
        where,
        // Sin responder primero (por vencimiento), luego las respondidas más recientes.
        orderBy: [{ respondedAt: { sort: 'desc', nulls: 'first' } }, { dueAt: 'asc' }, { sequence: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        select: {
          id: true,
          code: true,
          kind: true,
          status: true,
          consumerName: true,
          consumerEmail: true,
          orderNumber: true,
          filedAt: true,
          dueAt: true,
          respondedAt: true,
        },
      }),
      this.prisma.complaint.count({ where }),
    ]);
    return {
      total,
      items: rows.map(({ dueAt, ...row }) => ({ ...row, dueOn: toIso(dueAt) })),
    };
  }

  async orderIdByNumber(orderNumber: string): Promise<string | null> {
    if (!/^\d{1,18}$/.test(orderNumber)) return null;
    const order = await this.prisma.order.findUnique({
      where: { number: BigInt(orderNumber) },
      select: { id: true },
    });
    return order?.id ?? null;
  }

  async providerIdentity(): Promise<ProviderIdentity | null> {
    const row = await this.prisma.storeSetting.findUnique({ where: { key: 'legal_identity' } });
    const value = row?.value as Partial<ProviderIdentity> | undefined;
    if (
      typeof value?.legalName !== 'string' ||
      typeof value.ruc !== 'string' ||
      typeof value.fiscalAddress !== 'string'
    ) {
      return null;
    }
    return { legalName: value.legalName, ruc: value.ruc, fiscalAddress: value.fiscalAddress };
  }
}

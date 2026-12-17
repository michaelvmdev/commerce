import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError, type DomainError, ok, type Result } from '@commerce/kernel';

import { type Prisma } from '../../../../generated/prisma/client';
import { type OutboxMessage } from '../../../../shared/application/outbox';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type ReturnListFilter,
  type ReturnQueries,
  type ReturnReasons,
  type ReturnRepository,
  type ReturnSummary,
} from '../../application/ports';
import {
  type ItemCondition,
  type ReturnReason,
  ReturnRequest,
  type ReturnStatus,
} from '../../domain/return-request';

const include = {
  order: { select: { number: true, email: true, customerName: true } },
  reason: true,
  items: {
    include: { orderLine: { select: { sku: true, productTitle: true, variantTitle: true, position: true } } },
  },
} satisfies Prisma.ReturnRequestInclude;

type ReturnRow = Prisma.ReturnRequestGetPayload<{ include: typeof include }>;
type ReasonRow = Prisma.ReturnReasonGetPayload<object>;

const toReason = (row: ReasonRow): ReturnReason => ({
  code: row.code,
  name: row.name,
  storePaysShipping: row.storePaysShipping,
  restockable: row.restockable,
  isDefect: row.isDefect,
});

function toDomain(row: ReturnRow): ReturnRequest {
  return ReturnRequest.restore({
    id: row.id,
    number: Number(row.number),
    orderId: row.orderId,
    orderNumber: Number(row.order.number),
    customerId: row.customerId,
    customerName: row.order.customerName,
    email: row.order.email,
    status: row.status as ReturnStatus,
    reason: toReason(row.reason),
    comment: row.comment,
    items: [...row.items]
      .sort((a, b) => a.orderLine.position - b.orderLine.position)
      .map((item) => ({
        id: item.id,
        orderLineId: item.orderLineId,
        sku: item.orderLine.sku,
        productTitle: item.orderLine.productTitle,
        variantTitle: item.orderLine.variantTitle,
        quantity: item.quantity,
        refundCents: Number(item.refundCents ?? 0),
        taxCents: Number(item.taxCents),
        condition: item.inspectionResult as ItemCondition | null,
        accepted: item.accepted,
        inspectionNotes: item.inspectionNotes,
      })),
    shippingRefundCents: Number(row.shippingRefundCents),
    shippingTaxCents: Number(row.shippingTaxCents),
    estimatedRefundCents: Number(row.estimatedRefundCents),
    approvedRefundCents: row.approvedRefundCents === null ? null : Number(row.approvedRefundCents),
    approvedAt: row.approvedAt,
    approvedByStaffId: row.approvedByStaffId,
    rejectionReason: row.rejectionReason,
    rejectedAt: row.rejectedAt,
    cancelledAt: row.cancelledAt,
    receiptNumber: row.erpReceiptNumber,
    receivedAt: row.receivedAt,
    inspectedAt: row.inspectedAt,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    version: row.version,
  });
}

/** Columnas que cambian con el ciclo de vida (lo declarado por el cliente no se edita). */
function lifecycle(request: ReturnRequest) {
  const s = request.snapshot();
  return {
    status: s.status,
    approvedRefundCents: s.approvedRefundCents === null ? null : BigInt(s.approvedRefundCents),
    approvedAt: s.approvedAt,
    approvedByStaffId: s.approvedByStaffId,
    rejectionReason: s.rejectionReason,
    rejectedAt: s.rejectedAt,
    cancelledAt: s.cancelledAt,
    erpReceiptNumber: s.receiptNumber,
    receivedAt: s.receivedAt,
    inspectedAt: s.inspectedAt,
    resolvedAt: s.resolvedAt,
    resolution: s.status === 'resolved' ? ('refund' as const) : null,
  };
}

/** Solicitudes en `return_requests` + `return_request_items`; eventos en `outbox_events`. */
@Injectable()
export class PrismaReturnRepository implements ReturnRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ReturnRequest | null> {
    const row = await this.prisma.returnRequest.findUnique({ where: { id }, include });
    return row === null ? null : toDomain(row);
  }

  async forOrder(orderId: string): Promise<ReturnRequest[]> {
    const rows = await this.prisma.returnRequest.findMany({
      where: { orderId },
      include,
      orderBy: { number: 'asc' },
    });
    return rows.map(toDomain);
  }

  create(
    orderId: string,
    build: (number: number, previous: readonly ReturnRequest[]) => Result<ReturnRequest, DomainError>,
    events: (request: ReturnRequest) => readonly OutboxMessage[],
  ): Promise<Result<ReturnRequest, DomainError>> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const previous = (
        await tx.returnRequest.findMany({ where: { orderId }, include, orderBy: { number: 'asc' } })
      ).map(toDomain);
      const [sequence] = await tx.$queryRaw<
        { value: bigint }[]
      >`SELECT nextval('return_requests_number_seq') AS value`;
      const built = build(Number(sequence!.value), previous);
      if (!built.ok) return built;
      const s = built.value.snapshot();
      await tx.returnRequest.create({
        data: {
          id: s.id,
          number: BigInt(s.number),
          orderId: s.orderId,
          customerId: s.customerId,
          reasonCode: s.reason.code,
          comment: s.comment,
          returnMethod: 'drop_off',
          estimatedRefundCents: BigInt(s.estimatedRefundCents),
          shippingRefundCents: BigInt(s.shippingRefundCents),
          shippingTaxCents: BigInt(s.shippingTaxCents),
          createdAt: s.createdAt,
          version: s.version,
          ...lifecycle(built.value),
          items: {
            createMany: {
              data: s.items.map((item) => ({
                id: item.id,
                orderLineId: item.orderLineId,
                quantity: item.quantity,
                reasonCode: s.reason.code,
                refundCents: BigInt(item.refundCents),
                taxCents: BigInt(item.taxCents),
              })),
            },
          },
        },
      });
      await writeOutbox(tx, events(built.value));
      return ok(built.value);
    });
  }

  async save(
    request: ReturnRequest,
    expectedVersion: number,
    events: readonly OutboxMessage[],
  ): Promise<void> {
    const s = request.snapshot();
    const version = expectedVersion + 1;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.returnRequest.updateMany({
        where: { id: s.id, version: expectedVersion },
        data: { ...lifecycle(request), version },
      });
      if (updated.count === 0) throw new ConcurrencyConflictError('ReturnRequest', s.id);
      for (const item of s.items) {
        await tx.returnRequestItem.update({
          where: { id: item.id },
          data: {
            inspectionResult: item.condition,
            accepted: item.accepted,
            inspectionNotes: item.inspectionNotes,
          },
        });
      }
      await writeOutbox(tx, events);
    });
    request.persistedAs(version);
  }
}

/** Catálogo editable `return_reasons` (doc 06 §3.2). */
@Injectable()
export class PrismaReturnReasons implements ReturnReasons {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<ReturnReason[]> {
    const rows = await this.prisma.returnReason.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    return rows.map(toReason);
  }

  async find(code: string): Promise<ReturnReason | null> {
    const row = await this.prisma.returnReason.findFirst({ where: { code, isActive: true } });
    return row === null ? null : toReason(row);
  }
}

@Injectable()
export class PrismaReturnQueries implements ReturnQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: ReturnListFilter): Promise<{ items: ReturnSummary[]; total: number }> {
    const q = filter.q?.trim().replace(/^#/, '') ?? '';
    const asNumber = /^\d{1,18}$/.test(q) ? BigInt(q) : null;
    const where: Prisma.ReturnRequestWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(q === ''
        ? {}
        : {
            OR: [
              ...(asNumber === null ? [] : [{ number: asNumber }, { order: { number: asNumber } }]),
              { order: { email: { contains: q.toLowerCase() } } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.returnRequest.findMany({
        where,
        include: { order: { select: { number: true, email: true, customerName: true } }, reason: true },
        // `requested` (espera revisión) es el primer valor del enum: va primero.
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.returnRequest.count({ where }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        number: Number(row.number),
        orderId: row.orderId,
        orderNumber: Number(row.order.number),
        status: row.status as ReturnStatus,
        reasonName: row.reason.name,
        customerName: row.order.customerName,
        email: row.order.email,
        estimatedRefundCents: Number(row.estimatedRefundCents),
        approvedRefundCents: row.approvedRefundCents === null ? null : Number(row.approvedRefundCents),
        createdAt: row.createdAt,
      })),
    };
  }
}

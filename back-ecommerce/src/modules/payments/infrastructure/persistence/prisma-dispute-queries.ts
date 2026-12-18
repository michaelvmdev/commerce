import { Injectable } from '@nestjs/common';

import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type DisputeListFilter, type DisputeQueries, type DisputeSummary } from '../../application/ports';

/** Bandeja de contracargos del backoffice. */
@Injectable()
export class PrismaDisputeQueries implements DisputeQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: DisputeListFilter): Promise<{ items: DisputeSummary[]; total: number }> {
    const where: Prisma.DisputeWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.q === null ? {} : { OR: searchConditions(filter.q) }),
    };
    const [total, open, closed] = await Promise.all([
      this.prisma.dispute.count({ where }),
      this.prisma.dispute.findMany({
        where: { AND: [where, { status: { in: ['open', 'evidence_submitted'] } }] },
        orderBy: [{ evidenceDueAt: { sort: 'asc', nulls: 'last' } }, { openedAt: 'asc' }, { id: 'asc' }],
        include: {
          payment: { select: { orderId: true, providerChargeId: true, order: { select: { number: true } } } },
        },
        take: filter.page * filter.pageSize,
      }),
      this.prisma.dispute.findMany({
        where: { AND: [where, { status: { in: ['won', 'lost'] } }] },
        orderBy: [{ resolvedAt: 'desc' }, { id: 'desc' }],
        include: {
          payment: { select: { orderId: true, providerChargeId: true, order: { select: { number: true } } } },
        },
        take: filter.page * filter.pageSize,
      }),
    ]);
    const start = (filter.page - 1) * filter.pageSize;
    const rows = [...open, ...closed].slice(start, start + filter.pageSize);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        paymentId: row.paymentId,
        orderId: row.payment.orderId,
        orderNumber: Number(row.payment.order.number),
        chargeId: row.payment.providerChargeId,
        providerDisputeId: row.providerDisputeId,
        amountCents: Number(row.amountCents),
        reason: row.reason,
        status: row.status,
        evidenceDueAt: row.evidenceDueAt,
        openedAt: row.openedAt,
        resolvedAt: row.resolvedAt,
      })),
    };
  }
}

function searchConditions(q: string): Prisma.DisputeWhereInput[] {
  const conditions: Prisma.DisputeWhereInput[] = [
    { providerDisputeId: { equals: q } },
    { payment: { providerChargeId: { equals: q } } },
  ];
  const number = /^#?(\d{1,18})$/.exec(q)?.[1];
  if (number !== undefined) conditions.push({ payment: { order: { number: BigInt(number) } } });
  return conditions;
}

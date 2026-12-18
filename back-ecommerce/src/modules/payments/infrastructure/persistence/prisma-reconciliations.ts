import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type PaymentReconciliationRepository,
  type ReconciliationListFilter,
  type ReconciliationSource,
} from '../../application/ports';
import {
  type DayWindow,
  type LocalCharge,
  type LocalRefund,
  PaymentReconciliation,
  type PaymentReconciliationProps,
  type ReconciliationException,
  type ReconciliationStatus,
  type ReconciliationSummary,
} from '../../domain/reconciliation';

const PROVIDER = 'culqi';
const dateValue = (date: IsoDate) => new Date(`${date}T00:00:00.000Z`);
const isoDate = (value: Date): IsoDate => value.toISOString().slice(0, 10);
const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** Pagos y devoluciones de la tienda que entran en la conciliación de un día. */
@Injectable()
export class PrismaReconciliationSource implements ReconciliationSource {
  constructor(private readonly prisma: PrismaService) {}

  async localFacts(input: {
    readonly window: DayWindow;
    readonly chargeIds: readonly string[];
    readonly providerRefundIds: readonly string[];
  }): Promise<{ localCharges: LocalCharge[]; localRefunds: LocalRefund[] }> {
    const inWindow = { gte: input.window.from, lt: input.window.to };
    const [payments, refunds] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          provider: PROVIDER,
          providerChargeId: { not: null },
          OR: [{ providerChargeId: { in: [...input.chargeIds] } }, { paidAt: inWindow }],
        },
        select: {
          id: true,
          providerChargeId: true,
          amountCents: true,
          status: true,
          paidAt: true,
          order: { select: { number: true } },
        },
      }),
      this.prisma.refund.findMany({
        where: {
          payment: { provider: PROVIDER },
          OR: [
            { providerRefundId: { in: [...input.providerRefundIds] } },
            { createdAt: inWindow },
            { processedAt: inWindow },
          ],
        },
        select: {
          id: true,
          paymentId: true,
          providerRefundId: true,
          amountCents: true,
          status: true,
          failureMessage: true,
          createdAt: true,
          processedAt: true,
          payment: { select: { providerChargeId: true } },
          order: { select: { number: true } },
        },
      }),
    ]);
    return {
      localCharges: payments.map((payment) => ({
        paymentId: payment.id,
        orderNumber: Number(payment.order.number),
        chargeId: payment.providerChargeId!,
        amountCents: Number(payment.amountCents),
        status: payment.status,
        paidAt: payment.paidAt,
      })),
      localRefunds: refunds.map((refund) => ({
        refundId: refund.id,
        paymentId: refund.paymentId,
        orderNumber: Number(refund.order.number),
        chargeId: refund.payment.providerChargeId,
        providerRefundId: refund.providerRefundId,
        amountCents: Number(refund.amountCents),
        status: refund.status,
        failureMessage: refund.failureMessage,
        createdAt: refund.createdAt,
        processedAt: refund.processedAt,
      })),
    };
  }
}

type Row = Prisma.PaymentReconciliationGetPayload<object>;

function toProps(row: Row): PaymentReconciliationProps {
  return {
    date: isoDate(row.date),
    status: row.status as ReconciliationStatus,
    summary: row.summary as unknown as ReconciliationSummary,
    exceptions: row.exceptions as unknown as ReconciliationException[],
    runs: row.runs,
    lastRunAt: row.lastRunAt,
    review:
      row.reviewedAt === null || row.reviewedByStaffId === null
        ? null
        : { staffId: row.reviewedByStaffId, notes: row.reviewNotes, at: row.reviewedAt },
    version: row.version,
  };
}

@Injectable()
export class PrismaPaymentReconciliations implements PaymentReconciliationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async find(date: IsoDate): Promise<PaymentReconciliation | null> {
    const row = await this.prisma.paymentReconciliation.findUnique({ where: { date: dateValue(date) } });
    return row === null ? null : PaymentReconciliation.rehydrate(toProps(row));
  }

  async save(reconciliation: PaymentReconciliation, expectedVersion: number | null): Promise<void> {
    const s = reconciliation.snapshot();
    const data = {
      status: s.status,
      summary: s.summary as unknown as Prisma.InputJsonValue,
      exceptions: s.exceptions as unknown as Prisma.InputJsonValue,
      runs: s.runs,
      lastRunAt: s.lastRunAt,
      reviewedByStaffId: s.review?.staffId ?? null,
      reviewedAt: s.review?.at ?? null,
      reviewNotes: s.review?.notes ?? null,
      version: s.version,
    };
    if (expectedVersion === null) {
      try {
        await this.prisma.paymentReconciliation.create({ data: { date: dateValue(s.date), ...data } });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConcurrencyConflictError('PaymentReconciliation', s.date);
        throw error;
      }
      return;
    }
    const updated = await this.prisma.paymentReconciliation.updateMany({
      where: { date: dateValue(s.date), version: expectedVersion },
      data,
    });
    if (updated.count !== 1) throw new ConcurrencyConflictError('PaymentReconciliation', s.date);
  }

  async list(
    filter: ReconciliationListFilter,
  ): Promise<{ items: PaymentReconciliationProps[]; total: number }> {
    const where: Prisma.PaymentReconciliationWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.from === null && filter.to === null
        ? {}
        : {
            date: {
              ...(filter.from === null ? {} : { gte: dateValue(filter.from) }),
              ...(filter.to === null ? {} : { lte: dateValue(filter.to) }),
            },
          }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.paymentReconciliation.count({ where }),
      this.prisma.paymentReconciliation.findMany({
        where,
        orderBy: { date: 'desc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
    ]);
    return { total, items: rows.map(toProps) };
  }
}

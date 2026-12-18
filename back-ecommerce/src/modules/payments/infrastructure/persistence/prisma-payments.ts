import { Inject, Injectable } from '@nestjs/common';
import { ConcurrencyConflictError, type IdGenerator, UUID_PATTERN } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { type OutboxMessage } from '../../../../shared/application/outbox';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { orderPaidMessage, refundCompletedMessage } from '../../../orders/application/integration-events';
import { PrismaOrderRepository } from '../../../orders/infrastructure/persistence/prisma-orders';
import { type Order } from '../../../orders/domain/order';
import { type PaymentRepository, type WebhookInbox, type WebhookRecord } from '../../application/ports';
import { chargeDisputedMessage, disputeResolvedMessage } from '../../application/dispute-events';
import {
  type AttemptStatus,
  type DisputeEvidence,
  type DisputeProps,
  Payment,
  type PaymentAttemptProps,
  type PaymentMethod,
  type PaymentProps,
  type PaymentStatus,
  type RefundProps,
} from '../../domain/payment';

const PAYMENT_INCLUDE = {
  attempts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  refunds: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  disputes: { orderBy: [{ openedAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.PaymentInclude;

type PaymentRow = Prisma.PaymentGetPayload<{ include: typeof PAYMENT_INCLUDE }>;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const num = (value: bigint | null): number | null => (value === null ? null : Number(value));
const big = (value: number | null): bigint | null => (value === null ? null : BigInt(value));

/** Resumen de la respuesta de la pasarela en el intento (sin datos de tarjeta). */
interface AttemptSummary {
  readonly method?: PaymentMethod;
  readonly chargeId?: string | null;
  readonly message?: string | null;
}

function toProps(row: PaymentRow): PaymentProps {
  const metadata = (row.metadata ?? {}) as { stray?: boolean };
  return {
    id: row.id,
    orderId: row.orderId,
    provider: 'culqi',
    stray: metadata.stray === true,
    method: row.method as PaymentMethod,
    status: row.status as PaymentStatus,
    currency: 'PEN',
    amountCents: Number(row.amountCents),
    refundedCents: Number(row.refundedCents),
    providerChargeId: row.providerChargeId,
    cardBrand: row.cardBrand,
    cardLast4: row.cardLast4,
    cardBin: row.cardBin,
    installments: row.installments,
    providerFeeCents: num(row.providerFeeCents),
    failureCode: row.failureCode,
    failureMessage: row.failureMessage,
    paidAt: row.paidAt,
    failedAt: row.failedAt,
    attempts: row.attempts.map((attempt): PaymentAttemptProps => {
      const summary = (attempt.responseSummary ?? {}) as AttemptSummary;
      return {
        id: attempt.id,
        idempotencyKey: attempt.idempotencyKey,
        method: summary.method ?? (row.method as PaymentMethod),
        status: attempt.status as AttemptStatus,
        chargeId: summary.chargeId ?? null,
        errorCode: attempt.errorCode,
        message: summary.message ?? null,
        ip: attempt.ip,
        userAgent: attempt.userAgent,
        createdAt: attempt.createdAt,
      };
    }),
    refunds: row.refunds.map((refund): RefundProps => ({
      id: refund.id,
      amountCents: Number(refund.amountCents),
      reason: refund.reason,
      status: refund.status === 'processing' ? 'pending' : refund.status,
      providerRefundId: refund.providerRefundId,
      returnRequestId: refund.returnRequestId,
      requestedBy: { type: refund.requestedByType, id: refund.requestedById },
      processedAt: refund.processedAt,
      failureMessage: refund.failureMessage,
      createdAt: refund.createdAt,
    })),
    disputes: row.disputes.map((dispute): DisputeProps => {
      const evidence = dispute.evidence as {
        notes: string;
        submittedAt: string;
        submittedById: string | null;
      } | null;
      return {
        id: dispute.id,
        amountCents: Number(dispute.amountCents),
        reason: dispute.reason,
        providerDisputeId: dispute.providerDisputeId,
        status: dispute.status,
        evidenceDueAt: dispute.evidenceDueAt,
        evidence:
          evidence === null
            ? null
            : {
                notes: evidence.notes,
                submittedAt: new Date(evidence.submittedAt),
                submittedById: evidence.submittedById,
              },
        openedAt: dispute.openedAt,
        resolvedAt: dispute.resolvedAt,
      };
    }),
    createdAt: row.createdAt,
    version: row.version,
  };
}

function paymentData(s: PaymentProps) {
  return {
    method: s.method,
    status: s.status,
    amountCents: BigInt(s.amountCents),
    refundedCents: BigInt(s.refundedCents),
    providerChargeId: s.providerChargeId,
    cardBrand: s.cardBrand,
    cardLast4: s.cardLast4,
    cardBin: s.cardBin,
    installments: s.installments,
    providerFeeCents: big(s.providerFeeCents),
    failureCode: s.failureCode?.slice(0, 60) ?? null,
    failureMessage: s.failureMessage,
    paidAt: s.paidAt,
    failedAt: s.failedAt,
  };
}

/**
 * Pagos en `payments` + `payment_attempts` + `refunds`. El pedido, si cambió, se guarda con el
 * repositorio de pedidos **en la misma transacción** (pagado ⇔ pedido confirmado).
 */
@Injectable()
export class PrismaPaymentRepository implements PaymentRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: PrismaOrderRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async findById(paymentId: string): Promise<Payment | null> {
    if (!UUID_PATTERN.test(paymentId)) return null;
    const row = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: PAYMENT_INCLUDE });
    return row === null ? null : Payment.restore(toProps(row));
  }

  async findByOrder(orderId: string): Promise<Payment[]> {
    if (!UUID_PATTERN.test(orderId)) return [];
    const rows = await this.prisma.payment.findMany({
      where: { orderId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: PAYMENT_INCLUDE,
    });
    return rows.map((row) => Payment.restore(toProps(row)));
  }

  async findByDisputeId(disputeId: string): Promise<Payment | null> {
    if (!UUID_PATTERN.test(disputeId)) return null;
    const row = await this.prisma.payment.findFirst({
      where: { disputes: { some: { id: disputeId } } },
      include: PAYMENT_INCLUDE,
    });
    return row === null ? null : Payment.restore(toProps(row));
  }

  async findByChargeId(chargeId: string): Promise<Payment | null> {
    const row = await this.prisma.payment.findUnique({
      where: { provider_providerChargeId: { provider: 'culqi', providerChargeId: chargeId } },
      include: PAYMENT_INCLUDE,
    });
    return row === null ? null : Payment.restore(toProps(row));
  }

  async save(
    payment: Payment,
    expectedVersion: number | null,
    order?: { readonly order: Order; readonly expectedVersion: number },
  ): Promise<void> {
    const s = payment.snapshot();
    try {
      await this.prisma.$transaction(async (tx) => {
        if (expectedVersion === null) {
          await tx.payment.create({
            data: {
              id: s.id,
              orderId: s.orderId,
              provider: s.provider,
              currency: s.currency,
              metadata: s.stray ? { stray: true } : Prisma.DbNull,
              createdAt: s.createdAt,
              ...paymentData(s),
            },
          });
        } else {
          const updated = await tx.payment.updateMany({
            where: { id: s.id, version: expectedVersion },
            data: { ...paymentData(s), version: { increment: 1 } },
          });
          if (updated.count !== 1) throw new ConcurrencyConflictError('Payment', s.id);
        }
        for (const attempt of s.attempts) await upsertAttempt(tx, s.id, attempt);
        const before = new Map(
          (await tx.refund.findMany({ where: { paymentId: s.id }, select: { id: true, status: true } })).map(
            (row) => [row.id, row.status],
          ),
        );
        for (const refund of s.refunds) await upsertRefund(tx, s, refund);
        const disputesBefore = new Map(
          (await tx.dispute.findMany({ where: { paymentId: s.id }, select: { id: true, status: true } })).map(
            (row) => [row.id, row.status],
          ),
        );
        for (const dispute of s.disputes) await upsertDispute(tx, s.id, dispute);
        await writeOutbox(tx, await this.disputeMessages(tx, s, disputesBefore));
        // Un reembolso que cancela el pedido: la nota de crédito la emite el ERP con `OrderCancelled`.
        const cancelsOrder =
          order?.order.pendingEvents().some((event) => event.type === 'order.cancelled') ?? false;
        await writeOutbox(tx, await this.refundMessages(tx, s, before, cancelsOrder));
        if (order !== undefined) {
          const paidNow = order.order.pendingEvents().some((event) => event.type === 'order.paid');
          await this.orders.saveIn(tx, order.order, order.expectedVersion);
          // Pagado: el ERP confirma la reserva de stock (y emitirá el comprobante).
          if (paidNow && s.providerChargeId !== null) {
            await writeOutbox(tx, [
              orderPaidMessage(
                order.order,
                {
                  paymentId: s.id,
                  method: s.method,
                  chargeId: s.providerChargeId,
                  amountCents: s.amountCents,
                  cardBrand: s.cardBrand,
                  cardLast4: s.cardLast4,
                  installments: s.installments,
                  feeCents: s.providerFeeCents,
                  paidAt: s.paidAt ?? order.order.snapshot().paidAt ?? new Date(),
                },
                this.ids.next(),
              ),
            ]);
          }
        }
      });
    } catch (error) {
      // Otro pago principal del mismo pedido creado a la vez, o el mismo cargo ya registrado.
      if (isUniqueViolation(error)) throw new ConcurrencyConflictError('Payment', s.id);
      throw error;
    }
    payment.persistedAs(expectedVersion === null ? 0 : expectedVersion + 1);
    if (order !== undefined) order.order.persistedAs(order.expectedVersion + 1);
  }

  /**
   * `RefundCompleted` por cada reembolso que Culqi acaba de confirmar sin venir de una devolución
   * (esos los publica `returns`), solo del pago principal: el ERP ajusta la cuenta por cobrar y
   * emite la nota de crédito por el monto (salvo que cancele el pedido: entonces, la anulación).
   */
  private async refundMessages(
    tx: Prisma.TransactionClient,
    s: PaymentProps,
    before: ReadonlyMap<string, string>,
    cancelsOrder: boolean,
  ): Promise<OutboxMessage[]> {
    if (s.stray) return [];
    const confirmed = s.refunds.filter(
      (refund) =>
        refund.status === 'succeeded' &&
        refund.returnRequestId === null &&
        before.get(refund.id) !== 'succeeded',
    );
    if (confirmed.length === 0) return [];
    // Un cobro tardío devuelto sobre un pedido que nunca se pagó no tiene `OrderPaid` en el ERP.
    const paidOrder = await tx.order.findUniqueOrThrow({
      where: { id: s.orderId },
      select: { number: true, paidAt: true },
    });
    if (paidOrder.paidAt === null) return [];
    const orderNumber = Number(paidOrder.number);
    return confirmed.map((refund) =>
      refundCompletedMessage(
        {
          refundId: refund.id,
          orderId: s.orderId,
          orderNumber,
          amountCents: refund.amountCents,
          refundedAt: refund.processedAt ?? refund.createdAt,
          cancelsOrder,
        },
        this.ids.next(),
      ),
    );
  }

  /** `ChargeDisputed` por cada contracargo nuevo y `DisputeResolved` por cada uno recién resuelto. */
  private async disputeMessages(
    tx: Prisma.TransactionClient,
    s: PaymentProps,
    before: ReadonlyMap<string, string>,
  ): Promise<OutboxMessage[]> {
    const isClosed = (status: string | undefined) => status === 'won' || status === 'lost';
    const opened = s.disputes.filter((dispute) => !before.has(dispute.id));
    const resolved = s.disputes.filter(
      (dispute) => isClosed(dispute.status) && !isClosed(before.get(dispute.id)),
    );
    if ((opened.length === 0 && resolved.length === 0) || s.stray || s.providerChargeId === null) return [];
    const order = await tx.order.findUniqueOrThrow({ where: { id: s.orderId }, select: { number: true } });
    const charge = {
      orderId: s.orderId,
      orderNumber: Number(order.number),
      paymentId: s.id,
      chargeId: s.providerChargeId,
    };
    return [
      ...opened.map((dispute) => chargeDisputedMessage(charge, dispute, this.ids.next())),
      ...resolved.map((dispute) => disputeResolvedMessage(charge, dispute, this.ids.next())),
    ];
  }
}

async function upsertDispute(tx: Prisma.TransactionClient, paymentId: string, d: DisputeProps) {
  const evidence: Prisma.InputJsonValue | typeof Prisma.DbNull =
    d.evidence === null ? Prisma.DbNull : evidenceJson(d.evidence);
  await tx.dispute.upsert({
    where: { id: d.id },
    create: {
      id: d.id,
      paymentId,
      providerDisputeId: d.providerDisputeId,
      reason: d.reason,
      amountCents: BigInt(d.amountCents),
      status: d.status,
      evidenceDueAt: d.evidenceDueAt,
      evidence,
      openedAt: d.openedAt,
      resolvedAt: d.resolvedAt,
    },
    update: { status: d.status, evidence, resolvedAt: d.resolvedAt },
  });
}

const evidenceJson = (e: DisputeEvidence): Prisma.InputJsonValue => ({
  notes: e.notes,
  submittedAt: e.submittedAt.toISOString(),
  submittedById: e.submittedById,
});

async function upsertAttempt(tx: Prisma.TransactionClient, paymentId: string, a: PaymentAttemptProps) {
  const summary: AttemptSummary = { method: a.method, chargeId: a.chargeId, message: a.message };
  await tx.paymentAttempt.upsert({
    where: { id: a.id },
    create: {
      id: a.id,
      paymentId,
      idempotencyKey: a.idempotencyKey,
      status: a.status,
      requestSummary: { method: a.method },
      responseSummary: { ...summary },
      errorCode: a.errorCode?.slice(0, 60) ?? null,
      ip: a.ip,
      userAgent: a.userAgent,
      createdAt: a.createdAt,
    },
    update: {
      status: a.status,
      responseSummary: { ...summary },
      errorCode: a.errorCode?.slice(0, 60) ?? null,
    },
  });
}

async function upsertRefund(tx: Prisma.TransactionClient, s: PaymentProps, r: RefundProps) {
  await tx.refund.upsert({
    where: { id: r.id },
    create: {
      id: r.id,
      paymentId: s.id,
      orderId: s.orderId,
      returnRequestId: r.returnRequestId,
      amountCents: BigInt(r.amountCents),
      reason: r.reason,
      status: r.status,
      providerRefundId: r.providerRefundId,
      requestedByType: r.requestedBy.type,
      requestedById: r.requestedBy.id,
      processedAt: r.processedAt,
      failureMessage: r.failureMessage,
      createdAt: r.createdAt,
    },
    update: {
      status: r.status,
      providerRefundId: r.providerRefundId,
      processedAt: r.processedAt,
      failureMessage: r.failureMessage,
    },
  });
}

/** `payment_webhook_events`: un evento por id externo; uno que falló se reprocesa al reintentar. */
@Injectable()
export class PrismaWebhookInbox implements WebhookInbox {
  constructor(private readonly prisma: PrismaService) {}

  async receive(input: {
    externalEventId: string;
    eventType: string;
    payload: unknown;
    authenticated: boolean;
    now: Date;
  }): Promise<WebhookRecord> {
    const externalEventId = input.externalEventId.slice(0, 120);
    try {
      const row = await this.prisma.paymentWebhookEvent.create({
        data: {
          provider: 'culqi',
          externalEventId,
          eventType: input.eventType.slice(0, 80),
          payload: (input.payload ?? {}) as Prisma.InputJsonValue,
          signatureValid: input.authenticated,
          attempts: 1,
          receivedAt: input.now,
        },
        select: { id: true },
      });
      return { kind: 'new', id: row.id };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    const existing = await this.prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: { provider_externalEventId: { provider: 'culqi', externalEventId } },
      select: { id: true, processedAt: true },
    });
    if (existing.processedAt !== null) return { kind: 'duplicate' };
    await this.prisma.paymentWebhookEvent.update({
      where: { id: existing.id },
      data: { attempts: { increment: 1 }, processingError: null },
    });
    return { kind: 'new', id: existing.id };
  }

  async markProcessed(id: string, now: Date, note: string | null): Promise<void> {
    await this.prisma.paymentWebhookEvent.update({
      where: { id },
      data: { processedAt: now, processingError: note === null ? null : `ignored: ${note}` },
    });
  }

  async markFailed(id: string, error: string): Promise<void> {
    await this.prisma.paymentWebhookEvent.update({
      where: { id },
      data: { processingError: error.slice(0, 2000) },
    });
  }
}

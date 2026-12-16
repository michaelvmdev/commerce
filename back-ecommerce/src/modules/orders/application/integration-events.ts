import { createIntegrationEvent, orderCancelledV1, orderPaidV1 } from '@commerce/contracts';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { type Order } from '../domain/order';

/** Datos del cobro que viajan en `OrderPaid` (los toma el ERP para el comprobante y la CxC a Culqi). */
export interface PaidCharge {
  readonly paymentId: string;
  readonly method: 'card' | 'yape';
  readonly chargeId: string;
  readonly amountCents: number;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
  readonly installments: number | null;
  readonly feeCents: number | null;
  readonly paidAt: Date;
}

const message = (
  event: { eventId: string; eventType: string; eventVersion: number; payload: unknown },
  orderId: string,
  occurredAt: Date,
): OutboxMessage => ({
  eventId: event.eventId,
  eventType: event.eventType,
  eventVersion: event.eventVersion,
  aggregateType: 'Order',
  aggregateId: orderId,
  payload: event.payload,
  occurredAt,
});

/** `OrderPaid@1`: el ERP confirma la reserva de stock (y luego emite el comprobante). */
export function orderPaidMessage(order: Order, charge: PaidCharge, eventId: string): OutboxMessage {
  const s = order.snapshot();
  const event = createIntegrationEvent(
    orderPaidV1,
    { eventId, occurredAt: charge.paidAt },
    {
      orderId: s.id,
      orderNumber: s.number,
      paidAt: charge.paidAt.toISOString(),
      currency: s.currency,
      totalCents: s.totals.totalCents,
      payment: {
        paymentId: charge.paymentId,
        provider: 'culqi',
        method: charge.method,
        chargeId: charge.chargeId,
        amountCents: charge.amountCents,
        cardBrand: charge.cardBrand,
        cardLast4: charge.cardLast4,
        installments: charge.installments,
        feeCents: charge.feeCents,
      },
      lines: s.lines.map((line) => ({
        orderLineId: line.id,
        variantId: line.variantId,
        sku: line.sku,
        quantity: line.quantity,
      })),
    },
  );
  return message(event, s.id, charge.paidAt);
}

/** `OrderCancelled@1`: el ERP libera el stock reservado. */
export function orderCancelledMessage(order: Order, eventId: string): OutboxMessage | null {
  const s = order.snapshot();
  if (s.status !== 'cancelled' || s.cancelledAt === null) return null;
  const event = createIntegrationEvent(
    orderCancelledV1,
    { eventId, occurredAt: s.cancelledAt },
    {
      orderId: s.id,
      orderNumber: s.number,
      reason: s.cancelReason ?? 'Cancelado',
      cancelledBy: s.cancelledBy ?? 'system',
      cancelledAt: s.cancelledAt.toISOString(),
      wasPaid: s.paidAt !== null,
    },
  );
  return message(event, s.id, s.cancelledAt);
}

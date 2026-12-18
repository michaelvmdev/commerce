import { chargeDisputedV1, createIntegrationEvent, disputeResolvedV1 } from '@commerce/contracts';

import { type OutboxMessage } from '../../../shared/application/outbox';
import { type DisputeProps } from '../domain/payment';

/** Datos del cobro objetado que viajan con el contracargo. */
export interface DisputedCharge {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly paymentId: string;
  readonly chargeId: string;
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

/** `ChargeDisputed@1`: el ERP acredita la cuenta por cobrar a Culqi por lo que retiene. */
export function chargeDisputedMessage(
  charge: DisputedCharge,
  dispute: DisputeProps,
  eventId: string,
): OutboxMessage {
  const event = createIntegrationEvent(
    chargeDisputedV1,
    { eventId, occurredAt: dispute.openedAt },
    {
      disputeId: dispute.id,
      orderId: charge.orderId,
      orderNumber: charge.orderNumber,
      paymentId: charge.paymentId,
      provider: 'culqi',
      chargeId: charge.chargeId,
      providerDisputeId: dispute.providerDisputeId,
      amountCents: dispute.amountCents,
      currency: 'PEN',
      reason: dispute.reason,
      openedAt: dispute.openedAt.toISOString(),
    },
  );
  return message(event, charge.orderId, dispute.openedAt);
}

/** `DisputeResolved@1`: ganado, el ERP revierte lo acreditado; perdido, queda acreditado. */
export function disputeResolvedMessage(
  charge: DisputedCharge,
  dispute: DisputeProps,
  eventId: string,
): OutboxMessage {
  if (dispute.status !== 'won' && dispute.status !== 'lost') {
    throw new Error(`El contracargo ${dispute.id} no está resuelto`);
  }
  const resolvedAt = dispute.resolvedAt ?? dispute.openedAt;
  const event = createIntegrationEvent(
    disputeResolvedV1,
    { eventId, occurredAt: resolvedAt },
    {
      disputeId: dispute.id,
      orderId: charge.orderId,
      orderNumber: charge.orderNumber,
      provider: 'culqi',
      chargeId: charge.chargeId,
      amountCents: dispute.amountCents,
      outcome: dispute.status,
      resolvedAt: resolvedAt.toISOString(),
    },
  );
  return message(event, charge.orderId, resolvedAt);
}

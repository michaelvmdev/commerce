import { createIntegrationEvent, refundCompletedV1, returnRequestedV1 } from '@commerce/contracts';

import { type OutboxMessage } from '../../../shared/application/outbox';
import { type ReturnRequest } from '../domain/return-request';

const message = (
  event: { eventId: string; eventType: string; eventVersion: number; payload: unknown },
  returnId: string,
  occurredAt: Date,
): OutboxMessage => ({
  eventId: event.eventId,
  eventType: event.eventType,
  eventVersion: event.eventVersion,
  aggregateType: 'ReturnRequest',
  aggregateId: returnId,
  payload: event.payload,
  occurredAt,
});

/** `ReturnRequested@1` al aprobarse: el ERP abre la recepción y espera los productos. */
export function returnRequestedMessage(request: ReturnRequest, eventId: string): OutboxMessage | null {
  const s = request.snapshot();
  if (s.status !== 'approved' || s.approvedAt === null) return null;
  const event = createIntegrationEvent(
    returnRequestedV1,
    { eventId, occurredAt: s.approvedAt },
    {
      returnId: s.id,
      returnNumber: s.number,
      orderId: s.orderId,
      orderNumber: s.orderNumber,
      reason: s.reason,
      comment: s.comment,
      customer: { name: s.customerName, email: s.email },
      items: s.items.map((item) => ({
        orderLineId: item.orderLineId,
        sku: item.sku,
        quantity: item.quantity,
        refundCents: item.refundCents,
      })),
      shippingRefundCents: s.shippingRefundCents,
      approvedAt: s.approvedAt.toISOString(),
    },
  );
  return message(event, s.id, s.approvedAt);
}

/**
 * `RefundCompleted@1` al resolverse con un reembolso: el ERP emite la nota de crédito por las
 * unidades aceptadas (y el envío, si se devolvió).
 */
export function refundCompletedMessage(
  request: ReturnRequest,
  refundId: string,
  eventId: string,
): OutboxMessage | null {
  const s = request.snapshot();
  if (s.status !== 'resolved' || s.resolvedAt === null || !s.approvedRefundCents) return null;
  const accepted = request.acceptedItems();
  const event = createIntegrationEvent(
    refundCompletedV1,
    { eventId, occurredAt: s.resolvedAt },
    {
      refundId,
      returnId: s.id,
      orderId: s.orderId,
      orderNumber: s.orderNumber,
      amountCents: s.approvedRefundCents,
      refundedAt: s.resolvedAt.toISOString(),
      items: accepted.map((item) => ({
        orderLineId: item.orderLineId,
        quantity: item.quantity,
        totalCents: item.refundCents,
        taxCents: item.taxCents,
      })),
      shipping:
        accepted.length > 0 && s.shippingRefundCents > 0
          ? { totalCents: s.shippingRefundCents, taxCents: s.shippingTaxCents }
          : null,
      cancelsOrder: false,
    },
  );
  return message(event, s.id, s.resolvedAt);
}

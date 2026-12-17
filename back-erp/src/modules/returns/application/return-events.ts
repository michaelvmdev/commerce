import { type ReturnReceipt } from '../domain/return-receipt';

export interface ReturnInspectedMessage {
  readonly eventId: string;
  readonly eventType: 'ReturnInspected';
  readonly eventVersion: 1;
  readonly aggregateType: 'ReturnReceipt';
  readonly aggregateId: string;
  readonly occurredAt: Date;
  readonly payload: unknown;
}

/**
 * `ReturnInspected@1` para la tienda: qué se recibió y qué se aceptó por línea de su pedido (sin
 * montos: el reembolso lo calcula la tienda con lo que cobró). null si aún no se inspecciona.
 */
export function returnInspectedMessage(
  receipt: ReturnReceipt,
  eventId: string,
): ReturnInspectedMessage | null {
  const s = receipt.snapshot();
  if (s.status !== 'inspected' || s.receivedAt === null || s.inspectedAt === null) return null;
  return {
    eventId,
    eventType: 'ReturnInspected',
    eventVersion: 1,
    aggregateType: 'ReturnReceipt',
    aggregateId: s.id,
    occurredAt: s.inspectedAt,
    payload: {
      returnId: s.externalReturnId,
      orderId: s.externalOrderId,
      receiptNumber: s.number,
      receivedAt: s.receivedAt.toISOString(),
      inspectedAt: s.inspectedAt.toISOString(),
      items: s.items.map((item) => ({
        orderLineId: item.externalLineId,
        quantity: item.quantity,
        condition: item.condition,
        accepted: item.accepted === true,
        notes: item.notes,
      })),
    },
  };
}

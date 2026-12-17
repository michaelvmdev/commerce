import { type SalesChannel } from '../domain/sales-order';
import { type Shipment } from '../domain/shipment';
import { type ShipmentMessage } from './ports';

/**
 * `ShipmentDispatched@1` / `ShipmentDelivered@1` para el e-commerce (doc 05 §5): la foto completa
 * del despacho con los ids de línea del pedido de la tienda. null si el pedido no es de ese canal
 * o el despacho no está despachado ni entregado.
 */
export function shipmentMessage(
  shipment: Shipment,
  origin: { readonly channel: SalesChannel; readonly externalOrderId: string | null },
  eventId: string,
  now: Date,
): ShipmentMessage | null {
  const s = shipment.snapshot();
  if (origin.channel !== 'ecommerce' || origin.externalOrderId === null || s.dispatchedAt === null) {
    return null;
  }
  if (s.status !== 'dispatched' && s.status !== 'delivered') return null;
  return {
    eventId,
    eventType: s.status === 'delivered' ? 'ShipmentDelivered' : 'ShipmentDispatched',
    eventVersion: 1,
    aggregateId: s.id,
    occurredAt: now,
    payload: {
      shipmentId: s.id,
      orderId: origin.externalOrderId,
      shipmentNumber: s.number,
      status: s.status,
      carrier: s.carrier === null ? null : { code: s.carrier.code, name: s.carrier.name },
      trackingNumber: s.trackingNumber,
      trackingUrl: s.trackingUrl,
      dispatchedAt: s.dispatchedAt.toISOString(),
      deliveredAt: s.deliveredAt?.toISOString() ?? null,
      receivedBy: s.receivedBy,
      estimatedFrom: s.estimatedFrom,
      estimatedTo: s.estimatedTo,
      items: s.items.map((item) => ({
        orderLineId: item.externalLineId,
        sku: item.sku,
        quantity: item.quantity,
      })),
      version: s.version,
    },
  };
}

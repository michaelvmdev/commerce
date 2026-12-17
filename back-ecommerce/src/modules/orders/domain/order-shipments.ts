import { type FulfillmentStatus } from './order';

/**
 * Despacho del pedido según el ERP (proyección de `ShipmentDispatched`/`ShipmentDelivered`,
 * doc 05 §6.5). El ERP es dueño del envío físico; aquí solo se muestra y se deriva el estado de
 * preparación del pedido.
 */
export interface OrderShipment {
  readonly id: string;
  readonly orderId: string;
  /** `WEB-10004-1`. */
  readonly number: string;
  readonly status: 'dispatched' | 'delivered';
  readonly carrier: { readonly code: string; readonly name: string } | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
  readonly dispatchedAt: Date;
  readonly deliveredAt: Date | null;
  readonly receivedBy: string | null;
  readonly estimatedFrom: string | null;
  readonly estimatedTo: string | null;
  readonly items: readonly {
    readonly orderLineId: string;
    readonly sku: string;
    readonly quantity: number;
  }[];
  /** Versión del despacho en el ERP: se guarda solo una foto más nueva. */
  readonly version: number;
}

/**
 * Estado de preparación que resulta de los despachos: `partially_shipped` mientras alguna línea
 * no salió completa, `shipped` cuando salió todo y `delivered` cuando además llegaron todos los
 * despachos. null sin despachos (el estado actual no cambia).
 */
export function fulfillmentFromShipments(
  lines: readonly { readonly id: string; readonly quantity: number }[],
  shipments: readonly Pick<OrderShipment, 'status' | 'items'>[],
): FulfillmentStatus | null {
  if (shipments.length === 0) return null;
  const shipped = new Map<string, number>();
  for (const shipment of shipments) {
    for (const item of shipment.items) {
      shipped.set(item.orderLineId, (shipped.get(item.orderLineId) ?? 0) + item.quantity);
    }
  }
  if (lines.some((line) => (shipped.get(line.id) ?? 0) < line.quantity)) return 'partially_shipped';
  return shipments.every((shipment) => shipment.status === 'delivered') ? 'delivered' : 'shipped';
}

import { type DomainError, type Result } from '@commerce/kernel';
import { type SalesChannel, type SalesOrderStatus } from '../domain/sales-order';
import { type ShipmentStatus } from '../domain/shipment';

export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

export interface DispatchedShipment {
  readonly shipmentId: string;
  /** Canal del pedido: la venta directa factura cada despacho (`B2bShipmentDispatched`). */
  readonly channel: SalesChannel;
  readonly number: string;
  readonly warehouseId: string;
  readonly inventoryDocumentId: string;
  readonly inventoryDocumentNumber: string;
  readonly lines: readonly {
    readonly salesOrderLineId: string;
    readonly sku: string;
    readonly quantity: number;
  }[];
  readonly carrierCode: string | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
  readonly shipmentVersion: number;
  readonly orderStatus: SalesOrderStatus;
  readonly orderVersion: number;
}

/**
 * Despacho físico de un pedido de venta (doc 13 §7.3): en **una transacción** bloquea el pedido
 * y sus reservas, contabiliza la salida por venta en el libro de stock (consume las reservas y
 * congela el costo de venta), registra el despacho y actualiza el pedido. Usa las reglas del
 * agregado (`planDispatch`, `markDispatched`).
 */
export interface SalesFulfillment {
  dispatch(input: {
    orderId: string;
    expectedVersion: number;
    warehouseId: string | null;
    /** Courier activo; con su plantilla arma el enlace de seguimiento si no viene uno. */
    carrierId: string | null;
    trackingNumber: string | null;
    trackingUrl: string | null;
    staff: StaffRef;
    now: Date;
  }): Promise<Result<DispatchedShipment, DomainError>>;
}

export const SALES_FULFILLMENT = Symbol('SalesFulfillment');

export interface DeliveredShipment {
  readonly shipmentId: string;
  readonly number: string;
  readonly status: ShipmentStatus;
  readonly deliveredAt: Date;
  readonly receivedBy: string | null;
  readonly version: number;
}

/**
 * Seguimiento de un despacho ya salido: en una transacción bloquea el despacho, aplica la regla
 * del agregado (`Shipment.markDelivered`), guarda el evento de seguimiento y publica
 * `ShipmentDelivered` al outbox si el pedido es del e-commerce.
 */
export interface ShipmentTracking {
  markDelivered(input: {
    shipmentId: string;
    expectedVersion: number;
    deliveredAt: Date;
    receivedBy: string | null;
    staff: StaffRef;
    now: Date;
  }): Promise<Result<DeliveredShipment, DomainError>>;
}

export const SHIPMENT_TRACKING = Symbol('ShipmentTracking');

/** Evento de integración de un despacho, listo para el outbox (lo arma `shipmentMessage`). */
export interface ShipmentMessage {
  readonly eventId: string;
  readonly eventType: 'ShipmentDispatched' | 'ShipmentDelivered';
  readonly eventVersion: 1;
  readonly aggregateId: string;
  readonly occurredAt: Date;
  readonly payload: unknown;
}

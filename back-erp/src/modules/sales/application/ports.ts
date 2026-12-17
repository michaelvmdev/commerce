import { type DomainError, type Result } from '@commerce/kernel';
import { type SalesOrderStatus } from '../domain/sales-order';

export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

export interface DispatchedShipment {
  readonly shipmentId: string;
  readonly number: string;
  readonly warehouseId: string;
  readonly inventoryDocumentId: string;
  readonly inventoryDocumentNumber: string;
  readonly lines: readonly {
    readonly salesOrderLineId: string;
    readonly sku: string;
    readonly quantity: number;
  }[];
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
    trackingNumber: string | null;
    staff: StaffRef;
    now: Date;
  }): Promise<Result<DispatchedShipment, DomainError>>;
}

export const SALES_FULFILLMENT = Symbol('SalesFulfillment');

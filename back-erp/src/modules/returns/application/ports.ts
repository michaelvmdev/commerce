import { type DomainError, type Result } from '@commerce/kernel';

import { type StaffRef } from '../../inventory/domain/inventory-document';
import { type ReceiptStatus, type ReturnReceipt, type ReturnSource } from '../domain/return-receipt';

/** Recepciones de devolución (una por devolución de la tienda). */
export interface ReturnReceiptRepository {
  findById(id: string): Promise<ReturnReceipt | null>;
  findByExternal(externalReturnId: string): Promise<ReturnReceipt | null>;
  /** false si otra entrega del mismo evento la creó antes (índice único). */
  create(receipt: ReturnReceipt): Promise<boolean>;
}

/** Lo despachado del pedido de venta que nació de un pedido de la tienda; null si aún no llega. */
export interface ReturnSources {
  forEcommerceOrder(externalOrderId: string): Promise<ReturnSource | null>;
}

/**
 * Inspección en **una transacción**: bloquea la recepción, aplica `decide` (el agregado), devuelve
 * lo aceptado al stock con un documento `customer_return`, sube `quantity_returned` de las líneas
 * del pedido de venta y escribe `ReturnInspected` al outbox.
 */
export interface ReturnInspection {
  inspect(input: {
    readonly receiptId: string;
    readonly expectedVersion: number;
    readonly decide: (receipt: ReturnReceipt) => Result<void, DomainError>;
    readonly staff: StaffRef;
    readonly now: Date;
  }): Promise<Result<ReturnReceipt, DomainError>>;
}

export interface ReturnReceiptFilter {
  readonly status: ReceiptStatus | null;
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface ReturnReceiptRow {
  readonly id: string;
  readonly number: string;
  readonly status: ReceiptStatus;
  readonly salesOrderId: string;
  readonly salesOrderNumber: string;
  readonly warehouseId: string;
  readonly warehouseName: string;
  readonly reasonName: string;
  readonly customerName: string;
  readonly units: number;
  readonly approvedAt: Date;
  readonly inspectedAt: Date | null;
  readonly createdAt: Date;
}

export interface ReturnReceiptQueries {
  list(filter: ReturnReceiptFilter): Promise<{ items: ReturnReceiptRow[]; total: number }>;
}

export const RETURN_RECEIPT_REPOSITORY = Symbol('ReturnReceiptRepository');
export const RETURN_SOURCES = Symbol('ReturnSources');
export const RETURN_INSPECTION = Symbol('ReturnInspection');
export const RETURN_RECEIPT_QUERIES = Symbol('ReturnReceiptQueries');

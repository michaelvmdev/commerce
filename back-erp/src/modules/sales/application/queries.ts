import { type SalesOrderStatus } from '../domain/sales-order';

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface SalesOrderFilter {
  /** Número del pedido, nombre o documento del cliente. */
  readonly text: string | null;
  readonly status: SalesOrderStatus | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface SalesOrderRow {
  readonly id: string;
  readonly number: string;
  readonly channel: string;
  readonly status: SalesOrderStatus;
  readonly customerName: string | null;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly totalCents: number;
  readonly currency: string;
  readonly lines: number;
  /** Líneas sin almacén con stock. */
  readonly pendingAllocation: number;
  readonly placedAt: Date;
  readonly approvedAt: Date | null;
}

export interface SalesOrderDetail {
  readonly id: string;
  readonly number: string;
  readonly channel: string;
  readonly externalReference: string | null;
  readonly status: SalesOrderStatus;
  readonly currency: string;
  readonly customer: {
    readonly id: string;
    readonly documentType: string;
    readonly documentNumber: string;
    readonly name: string;
    readonly email: string | null;
    readonly phone: string | null;
  } | null;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly invoiceData: unknown;
  readonly shipTo: unknown;
  readonly shipping: unknown;
  readonly payment: unknown;
  readonly totals: {
    readonly itemsSubtotalCents: number;
    readonly discountCents: number;
    readonly shippingCents: number;
    readonly taxCents: number;
    readonly totalCents: number;
  };
  readonly warehouse: { readonly id: string; readonly code: string } | null;
  readonly placedAt: Date;
  readonly approvedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
  readonly lines: {
    readonly id: string;
    readonly lineNumber: number;
    readonly variantId: string;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly quantityShipped: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCategory: string;
    readonly taxCents: number;
    readonly isGift: boolean;
    /** Costo promedio (céntimos sin IGV) congelado al despachar. */
    readonly unitCostAtSaleCents: number | null;
    readonly reservation: {
      readonly status: string;
      readonly warehouseCode: string | null;
    } | null;
  }[];
  readonly shipments: {
    readonly id: string;
    readonly number: string;
    readonly status: string;
    readonly warehouseCode: string;
    readonly trackingNumber: string | null;
    readonly dispatchedAt: Date | null;
    readonly inventoryDocumentId: string | null;
    readonly items: { readonly salesOrderLineId: string; readonly sku: string; readonly quantity: number }[];
  }[];
  /** Comprobantes del pedido (`billing`): la boleta o factura y sus notas. */
  readonly invoices: {
    readonly id: string;
    readonly docType: string;
    /** `B001-00000123`. */
    readonly number: string;
    readonly status: string;
    readonly totalCents: number;
  }[];
  readonly version: number;
}

export interface SalesReadModel {
  orders(filter: SalesOrderFilter): Promise<Page<SalesOrderRow>>;
  order(id: string): Promise<SalesOrderDetail | null>;
}

export const SALES_READ_MODEL = Symbol('SalesReadModel');

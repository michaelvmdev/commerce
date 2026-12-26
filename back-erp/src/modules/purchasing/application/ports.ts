import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type StaffRef } from '../../inventory/domain/inventory-document';
import { type GoodsReceiptProps, type ReceiptInput } from '../domain/goods-receipt';
import { type PurchaseOrder, type PurchaseOrderStatus } from '../domain/purchase-order';
import { type Supplier, type SupplierKind, type SupplierStatus } from '../domain/supplier';

export interface SupplierRepository {
  findById(id: string): Promise<Supplier | null>;
  findByBankAccount(accountId: string): Promise<Supplier | null>;
  /** false si ya hay un proveedor con ese documento. */
  create(supplier: Supplier): Promise<boolean>;
  /** false si otro guardó antes (versión distinta). */
  save(supplier: Supplier, expectedVersion: number): Promise<boolean>;
}

export interface PurchaseOrderRepository {
  findById(id: string): Promise<PurchaseOrder | null>;
  /** `OC-000001` de la secuencia `purchase_order_number_seq`. */
  nextNumber(): Promise<string>;
  create(order: PurchaseOrder): Promise<void>;
  save(order: PurchaseOrder, expectedVersion: number): Promise<boolean>;
}

export interface WarehouseRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
}

export interface VariantRef {
  readonly id: string;
  readonly sku: string;
  readonly productName: string;
  /** Activo, comprable y con stock propio (los servicios y kits virtuales no se reciben). */
  readonly purchasable: boolean;
}

/** Datos de otros módulos que necesita una orden de compra. */
export interface PurchasingDirectory {
  warehouse(id: string): Promise<WarehouseRef | null>;
  variants(ids: readonly string[]): Promise<VariantRef[]>;
  /** Tasa del IGV vigente en puntos básicos (`settings`); null si no hay. */
  igvRateBasisPoints(on: IsoDate): Promise<number | null>;
  /** Tipo de cambio venta (SUNAT) más reciente hasta esa fecha, con 6 decimales; null si no hay. */
  exchangeRate(currency: 'USD', on: IsoDate): Promise<string | null>;
}

/**
 * Recepción en **una transacción**: bloquea la orden, aplica `receive` (dominio), contabiliza la
 * entrada `purchase_receipt` en la ubicación por defecto del almacén y guarda la recepción y la orden.
 */
export interface GoodsReceiving {
  receive(input: {
    readonly orderId: string;
    readonly expectedVersion: number;
    readonly receipt: ReceiptInput;
    readonly staff: StaffRef;
    readonly now: Date;
  }): Promise<Result<{ receipt: GoodsReceiptProps; orderVersion: number }, DomainError>>;
}

// ─── Consultas ───────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
}

export interface SupplierFilter {
  readonly q: string | null;
  readonly status: SupplierStatus | null;
  readonly kind: SupplierKind | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface SupplierRow {
  readonly id: string;
  readonly documentType: string;
  readonly documentNumber: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly kind: SupplierKind;
  readonly status: SupplierStatus;
  readonly currency: string;
  readonly paymentTermsDays: number;
  readonly pendingBankAccounts: number;
  readonly openOrders: number;
}

export interface PurchaseOrderFilter {
  readonly q: string | null;
  readonly status: PurchaseOrderStatus | null;
  readonly supplierId: string | null;
  readonly warehouseId: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface PurchaseOrderRow {
  readonly id: string;
  readonly number: string;
  readonly status: PurchaseOrderStatus;
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly warehouse: { readonly id: string; readonly code: string; readonly name: string };
  readonly currency: string;
  readonly totalCents: number;
  readonly expectedAt: string | null;
  readonly createdAt: Date;
}

export interface PurchaseOrderLineView {
  readonly id: string;
  readonly lineNumber: number;
  readonly variantId: string;
  readonly sku: string;
  readonly productName: string;
  readonly description: string;
  readonly purchaseUomCode: string | null;
  readonly uomFactor: number;
  readonly quantity: number;
  readonly quantityReceived: number;
  readonly quantityPending: number;
  readonly unitPrice: string;
  readonly discountPercent: string | null;
  readonly taxCategory: string;
  readonly lineTotalCents: number;
  readonly expectedAt: string | null;
}

export interface PurchaseOrderView {
  readonly id: string;
  readonly number: string;
  readonly status: PurchaseOrderStatus;
  readonly revision: number;
  readonly supplier: {
    readonly id: string;
    readonly legalName: string;
    readonly documentNumber: string;
    readonly status: SupplierStatus;
  };
  readonly warehouse: { readonly id: string; readonly code: string; readonly name: string };
  readonly currency: string;
  readonly exchangeRate: string | null;
  readonly paymentTermsDays: number;
  readonly expectedAt: string | null;
  readonly deliveryAddress: string | null;
  readonly notes: string | null;
  readonly incoterm: string | null;
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  /** Total con IGV en soles (lo que mira la aprobación). */
  readonly totalPenCents: number;
  readonly lines: PurchaseOrderLineView[];
  readonly approval: {
    readonly requestId: string;
    readonly status: string;
    readonly decidedAt: Date | null;
  } | null;
  readonly statusReason: string | null;
  readonly approvedAt: Date | null;
  readonly sentAt: Date | null;
  readonly closedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly createdBy: { readonly userId: string; readonly name: string | null };
  readonly createdAt: Date;
  readonly receipts: GoodsReceiptRow[];
  readonly version: number;
}

export interface GoodsReceiptFilter {
  readonly q: string | null;
  readonly purchaseOrderId: string | null;
  readonly warehouseId: string | null;
  readonly from: Date | null;
  readonly to: Date | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface GoodsReceiptRow {
  readonly id: string;
  readonly number: string;
  readonly purchaseOrderId: string;
  readonly purchaseOrderNumber: string;
  readonly supplierName: string;
  readonly warehouseCode: string;
  readonly supplierGuide: string | null;
  readonly unitsAccepted: number;
  readonly unitsRejected: number;
  readonly receivedAt: Date;
  readonly inventoryDocumentId: string | null;
}

export interface GoodsReceiptView extends GoodsReceiptRow {
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly receivedBy: { readonly userId: string | null; readonly name: string | null };
  readonly inventoryDocumentNumber: string | null;
  readonly notes: string | null;
  readonly lines: {
    readonly id: string;
    readonly purchaseOrderLineId: string | null;
    readonly lineNumber: number | null;
    readonly variantId: string;
    readonly sku: string;
    readonly productName: string;
    readonly quantityReceived: number;
    readonly quantityAccepted: number;
    readonly quantityRejected: number;
    readonly rejectionReason: string | null;
    readonly toStatus: string | null;
    readonly unitCost: string;
  }[];
}

export interface PurchasingQueries {
  listSuppliers(filter: SupplierFilter): Promise<Page<SupplierRow>>;
  listOrders(filter: PurchaseOrderFilter): Promise<Page<PurchaseOrderRow>>;
  order(id: string): Promise<PurchaseOrderView | null>;
  listReceipts(filter: GoodsReceiptFilter): Promise<Page<GoodsReceiptRow>>;
  receipt(id: string): Promise<GoodsReceiptView | null>;
}

export const SUPPLIER_REPOSITORY = Symbol('SupplierRepository');
export const PURCHASE_ORDER_REPOSITORY = Symbol('PurchaseOrderRepository');
export const PURCHASING_DIRECTORY = Symbol('PurchasingDirectory');
export const GOODS_RECEIVING = Symbol('GoodsReceiving');
export const PURCHASING_QUERIES = Symbol('PurchasingQueries');

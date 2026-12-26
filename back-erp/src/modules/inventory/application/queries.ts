import { type OnlineStockStatus } from '../domain/availability';
import {
  type InventoryDocumentStatus,
  type InventoryDocumentType,
  type MovementDirection,
  type StockStatus,
} from '../domain/inventory-document';
import { type ReservationStatus } from '../domain/reservations';
import { type LocationKind, type WarehouseKind } from '../domain/warehouse';

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface WarehouseView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: WarehouseKind;
  readonly ubigeoCode: string | null;
  readonly address: string | null;
  readonly sellsOnline: boolean;
  readonly onlineBufferUnits: number;
  readonly priority: number;
  readonly isActive: boolean;
  readonly locations: {
    readonly id: string;
    readonly code: string;
    readonly name: string | null;
    readonly kind: LocationKind | 'virtual';
    readonly isDefault: boolean;
    readonly isActive: boolean;
  }[];
}

export interface StockFilter {
  /** Nombre o SKU. */
  readonly text: string | null;
  /** Con almacén: las cantidades son las de ese almacén. */
  readonly warehouseId: string | null;
  readonly onlyInStock: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export interface StockRow {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly productId: string;
  readonly productName: string;
  readonly onHand: number;
  readonly blocked: number;
  /** Reservas asignadas a almacén. */
  readonly reserved: number;
  /** Reservas de red (pagos en curso o pagados sin almacén). */
  readonly networkReserved: number;
  /** Lo que la tienda puede vender. */
  readonly sellable: number;
  readonly status: OnlineStockStatus;
  readonly averageUnitCostCents: number | null;
  /** Valor del inventario de la empresa (sin IGV). */
  readonly valueCents: number;
}

export interface ReservationView {
  readonly id: string;
  readonly channel: string;
  readonly orderId: string;
  readonly orderLineId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly quantity: number;
  readonly status: ReservationStatus;
  readonly warehouseCode: string | null;
  readonly expiresAt: Date | null;
  readonly confirmedAt: Date | null;
  readonly releasedAt: Date | null;
  readonly releaseReason: string | null;
  readonly createdAt: Date;
}

export interface StockDetail {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly productName: string;
  readonly valuation: {
    readonly quantity: number;
    readonly valueCents: number;
    readonly averageUnitCostCents: number | null;
  };
  readonly online: {
    readonly available: number;
    readonly networkReserved: number;
    readonly sellable: number;
    readonly status: OnlineStockStatus;
    readonly version: number;
  };
  readonly warehouses: {
    readonly warehouseId: string;
    readonly code: string;
    readonly name: string;
    readonly onHand: number;
    readonly blocked: number;
    readonly reserved: number;
    readonly available: number;
  }[];
  readonly balances: {
    readonly warehouseCode: string;
    readonly locationId: string;
    readonly locationCode: string;
    readonly status: StockStatus;
    readonly quantity: number;
  }[];
  /** Reservas que ocupan stock (pendientes, confirmadas o asignadas). */
  readonly reservations: ReservationView[];
}

export interface MovementFilter {
  readonly variantId: string | null;
  readonly warehouseId: string | null;
  readonly from: Date | null;
  readonly to: Date | null;
  readonly page: number;
  readonly pageSize: number;
}

/** Fila del kardex (doc 13 §11): un reporte sobre el ledger. */
export interface MovementRow {
  readonly id: string;
  readonly occurredAt: Date;
  readonly documentId: string;
  readonly documentNumber: string;
  readonly documentType: string;
  readonly variantId: string;
  readonly sku: string;
  readonly warehouseCode: string;
  readonly locationCode: string;
  readonly direction: MovementDirection;
  readonly quantity: number;
  readonly fromStatus: StockStatus | null;
  readonly toStatus: StockStatus | null;
  readonly unitCostCents: number;
  readonly totalCostCents: number;
  readonly balanceQuantityAfter: number | null;
  readonly averageCostAfterCents: number | null;
  readonly sunatOperationType: string | null;
}

export interface DocumentFilter {
  readonly type: InventoryDocumentType | null;
  readonly status: InventoryDocumentStatus | null;
  readonly warehouseId: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface DocumentSummary {
  readonly id: string;
  readonly number: string;
  readonly type: InventoryDocumentType;
  readonly status: InventoryDocumentStatus;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly reference: string | null;
  readonly notes: string | null;
  readonly occurredAt: Date;
  readonly createdBy: string | null;
  readonly lineCount: number;
  readonly units: number;
  readonly approvalRequestId: string | null;
  readonly postedAt: Date | null;
  readonly cancelledAt: Date | null;
}

export interface DocumentDetail extends DocumentSummary {
  readonly version: number;
  readonly postedBy: string | null;
  readonly cancelReason: string | null;
  readonly lines: {
    readonly id: string;
    readonly variantId: string;
    readonly sku: string;
    readonly name: string;
    readonly locationCode: string | null;
    readonly direction: MovementDirection;
    readonly quantity: number;
    readonly fromStatus: StockStatus | null;
    readonly toStatus: StockStatus | null;
    readonly unitCostCents: number | null;
    /** Revaloración de costo: valor agregado a las unidades de la línea. */
    readonly valueCents: number | null;
  }[];
  readonly movements: MovementRow[];
}

export interface ReservationFilter {
  readonly status: ReservationStatus | null;
  readonly orderId: string | null;
  readonly variantId: string | null;
  readonly page: number;
  readonly pageSize: number;
}

/** Lecturas del inventario para el backoffice (sin reglas: las escrituras pasan por los casos de uso). */
export interface InventoryReadModel {
  warehouses(): Promise<WarehouseView[]>;
  stock(filter: StockFilter): Promise<Page<StockRow>>;
  stockOf(variantId: string): Promise<StockDetail | null>;
  movements(filter: MovementFilter): Promise<Page<MovementRow>>;
  documents(filter: DocumentFilter): Promise<Page<DocumentSummary>>;
  document(id: string): Promise<DocumentDetail | null>;
  reservations(filter: ReservationFilter): Promise<Page<ReservationView>>;
}

export const INVENTORY_READ_MODEL = Symbol('InventoryReadModel');

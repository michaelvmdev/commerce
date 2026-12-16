import { type DomainError, type Result } from '@commerce/kernel';
import { type InventoryDocument, type StaffRef } from './inventory-document';
import { type ReservationLine, type RequestedLine } from './reservations';
import { type LocationKind, type NewWarehouse, type WarehouseSettings } from './warehouse';

/** Evento de integración listo para `outbox_events` (ya validado contra su contrato). */
export interface OutboxMessage {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly occurredAt: Date;
}

export interface WarehouseInfo {
  readonly id: string;
  readonly code: string;
  readonly isActive: boolean;
  /** Ubicación por defecto (`GENERAL`). */
  readonly defaultLocationId: string;
  readonly locationIds: readonly string[];
}

export interface WarehouseRepository {
  findById(id: string): Promise<WarehouseInfo | null>;
  /** Crea el almacén con sus ubicaciones `GENERAL` (por defecto) y `CUARENTENA`. 409 si el código existe. */
  create(
    id: string,
    input: NewWarehouse,
    locationIds: { general: string; quarantine: string },
  ): Promise<Result<void, DomainError>>;
  /**
   * Cambia la configuración y, si cambia lo que se vende online (activo, `sellsOnline`, colchón),
   * recalcula el disponible de sus SKUs y publica `StockUpdated` en la misma transacción.
   */
  update(id: string, settings: WarehouseSettings, now: Date): Promise<void>;
  addLocation(input: {
    id: string;
    warehouseId: string;
    code: string;
    name: string | null;
    kind: LocationKind;
  }): Promise<Result<void, DomainError>>;
}

export interface InventoryDocumentRepository {
  /** Correlativo legible (`INV-000001`) de una secuencia de la BD. */
  nextNumber(): Promise<string>;
  findById(id: string): Promise<InventoryDocument | null>;
  /** SKUs (de los indicados) que ya tienen movimientos en el almacén: no admiten saldo inicial. */
  variantsWithMovements(warehouseId: string, variantIds: readonly string[]): Promise<string[]>;
  /** SKUs (de los indicados) que existen y no están archivados. */
  existingVariants(variantIds: readonly string[]): Promise<string[]>;
  /** Costo promedio vigente por SKU (céntimos, con decimales; null sin stock): valor estimado de un ajuste. */
  averageCosts(variantIds: readonly string[]): Promise<ReadonlyMap<string, number | null>>;
  /** Inserta (`expectedVersion` null) o actualiza con concurrencia optimista (sin movimientos). */
  save(document: InventoryDocument, expectedVersion: number | null): Promise<void>;
}

/**
 * Libro de stock: contabiliza un documento en **una transacción** (doc 13 §4.3 y §5): bloquea
 * valorizaciones y saldos en orden de SKU, aplica `planPosting`, inserta los movimientos
 * inmutables, actualiza saldos, resúmenes por almacén, valorización y disponible online, publica
 * `StockUpdated` y marca el documento contabilizado. Si falta stock no cambia nada.
 */
export interface StockLedger {
  post(
    document: InventoryDocument,
    expectedVersion: number | null,
    postedBy: StaffRef,
    now: Date,
  ): Promise<Result<void, DomainError>>;
}

export type ReserveOutcome =
  | { readonly kind: 'reserved'; readonly expiresAt: Date; readonly lines: readonly ReservationLine[] }
  | {
      readonly kind: 'insufficient_stock';
      readonly lines: readonly {
        readonly variantId: string;
        readonly requested: number;
        readonly available: number;
      }[];
    };

export type ConfirmOutcome =
  | {
      readonly kind: 'confirmed';
      readonly shortages: readonly { readonly variantId: string; readonly quantity: number }[];
    }
  | { readonly kind: 'nothing_to_do' };

/**
 * Reservas de red con decremento condicional atómico sobre `stock_summaries` (doc 13 §5): en una
 * transacción bloquea las reservas del pedido y los resúmenes de sus SKUs en orden, aplica el plan
 * del dominio y publica `StockUpdated`. Sin llamadas externas dentro.
 */
export interface ReservationStore {
  reserve(input: {
    orderId: string;
    channel: 'ecommerce';
    lines: readonly RequestedLine[];
    now: Date;
  }): Promise<Result<ReserveOutcome, DomainError>>;
  /** `OrderPaid`: confirma; si alguna venció y ya no hay stock, la deja vencida y la informa. */
  confirm(orderId: string, now: Date): Promise<ConfirmOutcome>;
  /** `OrderCancelled`: libera lo que ocupa stock de red. false si no había nada que liberar. */
  release(orderId: string, reason: string, now: Date): Promise<boolean>;
  /** Barrido de reservas `soft` vencidas (Vercel Cron). Devuelve cuántas venció. */
  expireDue(now: Date, limit: number): Promise<number>;
}

export const WAREHOUSE_REPOSITORY = Symbol('WarehouseRepository');
export const INVENTORY_DOCUMENT_REPOSITORY = Symbol('InventoryDocumentRepository');
export const STOCK_LEDGER = Symbol('StockLedger');
export const RESERVATION_STORE = Symbol('ReservationStore');

import { type WarehouseRef } from '../domain/initial-stock-sheet';
import { type RowError, type SheetRecord, type SheetRow } from '../domain/sheet';

/** Qué carga el trabajo: `products` (productos y precios) o `initial_stock` (saldo inicial valorizado). */
export type ImportEntity = 'products' | 'initial_stock';
export type ImportMode = 'dry_run' | 'execute';
export type ImportJobStatus =
  'uploaded' | 'validating' | 'validated' | 'running' | 'completed' | 'failed' | 'cancelled';
export type ImportRowStatus = 'ok' | 'error' | 'skipped';

export interface ImportRowRecord {
  readonly rowNumber: number;
  readonly status: ImportRowStatus;
  readonly data: SheetRecord;
  readonly errors: readonly RowError[];
  readonly createdEntityType: string | null;
  readonly createdEntityId: string | null;
}

/** Resultado de ejecutar una fila (se guarda en cuanto se procesa su producto). */
export interface ImportRowResult {
  readonly rowNumber: number;
  readonly status: 'ok' | 'error';
  readonly errors: readonly RowError[];
  readonly createdEntityType: string | null;
  readonly createdEntityId: string | null;
}

export interface NewImportJob {
  readonly id: string;
  readonly entity: ImportEntity;
  readonly fileId: string;
  readonly createdByUserId: string;
  readonly validatedAt: Date;
  readonly rows: readonly ImportRowRecord[];
}

export interface ImportJobState {
  readonly id: string;
  readonly entity: string;
  readonly status: ImportJobStatus;
  readonly errorRows: number;
  readonly startedAt: Date | null;
}

export interface ImportJobRepository {
  /** Trabajo simulado (`dry_run`, `validated`) con todas sus filas. */
  create(job: NewImportJob): Promise<void>;
  find(id: string): Promise<ImportJobState | null>;
  /**
   * Pasa a `running` si está `validated` o si quedó `running` desde antes de `staleBefore`
   * (una ejecución que murió). Solo un proceso gana: devuelve `false` a los demás.
   */
  claim(id: string, now: Date, staleBefore: Date): Promise<boolean>;
  /** Filas `ok` aún sin entidad creada (lo que falta ejecutar). */
  pendingRows(id: string): Promise<SheetRow[]>;
  saveRowResults(id: string, results: readonly ImportRowResult[]): Promise<void>;
  /** Recuenta las filas y deja el trabajo `completed` en modo `execute`. */
  complete(id: string, now: Date): Promise<void>;
}

/** Referencias que el archivo nombra por código o nombre. */
export interface ProductImportLookup {
  /** Código (mayúsculas) → id, solo categorías activas. */
  categoryIds(codes: readonly string[]): Promise<Map<string, string>>;
  /** Nombre en minúsculas → id, solo marcas activas. */
  brandIds(names: readonly string[]): Promise<Map<string, string>>;
  existingSkus(skus: readonly string[]): Promise<string[]>;
}

/** Referencias del stock inicial: almacenes por código, SKUs y lo que ya tiene movimientos. */
export interface InitialStockLookup {
  /** Código (mayúsculas) → almacén con sus ubicaciones (también los inactivos, para avisar). */
  warehouses(codes: readonly string[]): Promise<Map<string, WarehouseRef>>;
  /** SKU (mayúsculas) → id, solo variantes que existen y no están archivadas. */
  variantIds(skus: readonly string[]): Promise<Map<string, string>>;
  /** Claves `almacén|variante` (`loadedKey`) de las combinaciones que ya tienen movimientos. */
  loaded(warehouseIds: readonly string[], variantIds: readonly string[]): Promise<Set<string>>;
}

// ─── Lectura ─────────────────────────────────────────────────────────────────

export interface ImportJobView {
  readonly id: string;
  readonly entity: string;
  readonly mode: ImportMode;
  readonly status: ImportJobStatus;
  readonly file: { readonly id: string; readonly name: string } | null;
  readonly totalRows: number;
  readonly okRows: number;
  readonly errorRows: number;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly createdByUserId: string;
  readonly createdAt: Date;
}

export type ImportRowView = ImportRowRecord;

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface ImportReadModel {
  list(criteria: { entity?: string; page: number; pageSize: number }): Promise<Page<ImportJobView>>;
  job(id: string): Promise<ImportJobView | null>;
  rows(
    jobId: string,
    criteria: { status?: ImportRowStatus; page: number; pageSize: number },
  ): Promise<Page<ImportRowView>>;
}

export const IMPORT_JOB_REPOSITORY = Symbol('ImportJobRepository');
export const PRODUCT_IMPORT_LOOKUP = Symbol('ProductImportLookup');
export const IMPORT_READ_MODEL = Symbol('ImportReadModel');
export const INITIAL_STOCK_LOOKUP = Symbol('InitialStockLookup');

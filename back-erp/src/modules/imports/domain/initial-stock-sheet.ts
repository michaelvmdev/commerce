import { type DomainError, type Result } from '@commerce/kernel';
import { parseSoles, plainText, readSheet, type RowError, type SheetRow, templateCsv } from './sheet';

/**
 * Plantilla CSV del **stock inicial valorizado** (doc 17 §3.9, doc 13 §4.2): una fila por SKU,
 * almacén, ubicación y estado, con las unidades contadas y el costo unitario **sin IGV**. Cada
 * almacén se carga con documentos `initial_balance` (tipo de operación SUNAT 16), que solo admiten
 * SKUs sin movimientos en ese almacén: lo que ya se movió se corrige con un ajuste.
 */
export const INITIAL_STOCK_COLUMNS = [
  { name: 'almacen', required: true, help: 'Código del almacén (p. ej. PRINCIPAL)' },
  {
    name: 'ubicacion',
    required: false,
    help: 'Código de la ubicación; vacío = la ubicación por defecto del almacén (GENERAL)',
  },
  { name: 'sku', required: true, help: 'SKU existente en el ERP' },
  { name: 'producto', required: false, help: 'Solo de referencia para quien llena la hoja: no se valida' },
  { name: 'cantidad', required: true, help: 'Unidades contadas (entero mayor que cero)' },
  { name: 'costo_unitario', required: true, help: 'Costo unitario en soles SIN IGV: 12.50 o 12,50' },
  { name: 'estado', required: false, help: 'disponible (por defecto), cuarentena, dañado o vencido' },
] as const;

export type InitialStockColumn = (typeof INITIAL_STOCK_COLUMNS)[number]['name'];
export type InitialStockRecord = Partial<Record<InitialStockColumn, string>>;
export type StockStatusCode = 'available' | 'quarantine' | 'damaged' | 'expired';

/** Los mismos topes del documento de inventario (cantidad por línea y costo unitario). */
export const MAX_QUANTITY = 1_000_000;
export const MAX_UNIT_COST_CENTS = 100_000_000;
/** Líneas por documento de inventario: un almacén con más se reparte en varios documentos. */
export const MAX_DOCUMENT_LINES = 500;

const STATUSES: Readonly<Record<string, StockStatusCode>> = {
  disponible: 'available',
  cuarentena: 'quarantine',
  danado: 'damaged',
  vencido: 'expired',
};

/** Fila válida por sí sola, con los códigos tal como los escribió el negocio (en mayúsculas). */
export interface StockLineDraft {
  readonly rowNumber: number;
  readonly warehouseCode: string;
  readonly locationCode: string | null;
  readonly sku: string;
  readonly quantity: number;
  readonly unitCostCents: number;
  readonly status: StockStatusCode;
}

export interface StockSheetParse {
  readonly drafts: readonly StockLineDraft[];
  readonly errors: ReadonlyMap<number, readonly RowError[]>;
  /** Almacén + SKU de cada fila (también de las que fallaron): se cargan o fallan juntas. */
  readonly groups: ReadonlyMap<number, string>;
}

export interface WarehouseRef {
  readonly id: string;
  readonly isActive: boolean;
  readonly defaultLocationId: string;
  /** Código (mayúsculas) → id. */
  readonly locations: ReadonlyMap<string, string>;
}

/** Lo que la BD sabe de los códigos del archivo. */
export interface StockReferences {
  /** Código (mayúsculas) → almacén. */
  readonly warehouses: ReadonlyMap<string, WarehouseRef>;
  /** SKU (mayúsculas) → id de la variante, solo las que existen y no están archivadas. */
  readonly variants: ReadonlyMap<string, string>;
  /** `almacén|variante` que ya tienen movimientos: no admiten saldo inicial. */
  readonly loaded: ReadonlySet<string>;
}

export interface StockLine extends StockLineDraft {
  readonly warehouseId: string;
  readonly locationId: string;
  readonly variantId: string;
}

export interface StockCheck {
  readonly lines: readonly StockLine[];
  readonly errors: ReadonlyMap<number, readonly RowError[]>;
}

/** Lo que se contabiliza en un documento `initial_balance`. */
export interface StockDocumentPlan {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly lines: readonly StockLine[];
}

export const loadedKey = (warehouseId: string, variantId: string) => `${warehouseId}|${variantId}`;

export function readInitialStockSheet(
  cells: readonly (readonly string[])[],
): Result<SheetRow<InitialStockRecord>[], DomainError> {
  return readSheet(cells, INITIAL_STOCK_COLUMNS);
}

// ─── Validación de cada fila ─────────────────────────────────────────────────

/** Valida cada fila por sí sola y avisa de las repetidas (mismo almacén, ubicación, SKU y estado). */
export function parseInitialStockRows(rows: readonly SheetRow<InitialStockRecord>[]): StockSheetParse {
  const errors = new Map<number, RowError[]>();
  const groups = new Map<number, string>();
  const drafts: StockLineDraft[] = [];
  const firstRowByLine = new Map<string, number>();

  for (const row of rows) {
    const parsed = parseRow(row);
    const r = row.record;
    groups.set(row.rowNumber, groupKey(r.almacen?.toUpperCase() ?? '', r.sku?.toUpperCase() ?? ''));
    if (parsed.draft === null) {
      errors.set(row.rowNumber, parsed.errors);
      continue;
    }
    const draft = parsed.draft;
    const lineKey = [draft.warehouseCode, draft.locationCode ?? '', draft.sku, draft.status].join('|');
    const previous = firstRowByLine.get(lineKey);
    if (previous !== undefined) {
      errors.set(row.rowNumber, [
        {
          field: 'sku',
          code: 'imports.duplicate_line_in_file',
          message: `Repite la fila ${previous} (mismo almacén, ubicación, SKU y estado): súmalas en una`,
        },
      ]);
      continue;
    }
    firstRowByLine.set(lineKey, row.rowNumber);
    drafts.push(draft);
  }
  return { drafts, errors, groups };
}

function parseRow(row: SheetRow<InitialStockRecord>): { draft: StockLineDraft | null; errors: RowError[] } {
  const r = row.record;
  const errors: RowError[] = [];
  const fail = (field: InitialStockColumn, code: string, message: string) =>
    errors.push({ field, code, message });

  if (r.almacen === undefined) fail('almacen', 'imports.required', 'El almacén es obligatorio');
  if (r.sku === undefined) fail('sku', 'imports.required', 'El SKU es obligatorio');

  let quantity: number | null = null;
  if (r.cantidad === undefined) fail('cantidad', 'imports.required', 'La cantidad es obligatoria');
  else if (!/^\d{1,7}$/.test(r.cantidad) || Number(r.cantidad) === 0 || Number(r.cantidad) > MAX_QUANTITY) {
    fail(
      'cantidad',
      'imports.invalid_quantity',
      `La cantidad debe ser un entero entre 1 y ${MAX_QUANTITY.toLocaleString('es-PE')}`,
    );
  } else quantity = Number(r.cantidad);

  let unitCostCents: number | null = null;
  if (r.costo_unitario === undefined) {
    fail('costo_unitario', 'imports.required', 'El costo unitario sin IGV es obligatorio');
  } else {
    const cost = parseSoles(r.costo_unitario, false, 'El costo unitario');
    if (!cost.ok) fail('costo_unitario', cost.error.code, cost.error.message);
    else if (cost.value > MAX_UNIT_COST_CENTS) {
      fail('costo_unitario', 'imports.invalid_amount', 'El costo unitario no puede superar S/ 1,000,000.00');
    } else unitCostCents = cost.value;
  }

  const status = r.estado === undefined ? 'available' : (STATUSES[plainText(r.estado)] ?? null);
  if (status === null) {
    fail('estado', 'imports.invalid_stock_status', 'Use disponible, cuarentena, dañado o vencido');
  }

  if (errors.length > 0) return { draft: null, errors };
  return {
    draft: {
      rowNumber: row.rowNumber,
      warehouseCode: r.almacen!.toUpperCase(),
      locationCode: r.ubicacion?.toUpperCase() ?? null,
      sku: r.sku!.toUpperCase(),
      quantity: quantity!,
      unitCostCents: unitCostCents!,
      status: status!,
    },
    errors,
  };
}

const groupKey = (warehouseCode: string, sku: string) => `${warehouseCode}|${sku}`;

// ─── Contra la BD ────────────────────────────────────────────────────────────

/**
 * Resuelve almacén, ubicación y SKU con lo que sabe la BD. Las filas de un mismo SKU en un
 * almacén **se cargan o fallan juntas**: si se cargara una parte, el resto ya no admitiría
 * saldo inicial (el SKU tendría movimientos en ese almacén).
 */
export function resolveInitialStock(parse: StockSheetParse, refs: StockReferences): StockCheck {
  const errors = new Map<number, RowError[]>([...parse.errors].map(([row, list]) => [row, [...list]]));
  const add = (rowNumber: number, error: RowError) =>
    errors.set(rowNumber, [...(errors.get(rowNumber) ?? []), error]);

  const candidates: StockLine[] = [];
  const seen = new Map<string, number>();
  for (const draft of parse.drafts) {
    const warehouse = refs.warehouses.get(draft.warehouseCode);
    const variantId = refs.variants.get(draft.sku);
    if (warehouse === undefined) {
      add(draft.rowNumber, {
        field: 'almacen',
        code: 'imports.unknown_warehouse',
        message: `No existe un almacén con el código ${draft.warehouseCode}`,
      });
    } else if (!warehouse.isActive) {
      add(draft.rowNumber, {
        field: 'almacen',
        code: 'imports.inactive_warehouse',
        message: `El almacén ${draft.warehouseCode} está inactivo`,
      });
    }
    const locationId =
      warehouse === undefined
        ? undefined
        : draft.locationCode === null
          ? warehouse.defaultLocationId
          : warehouse.locations.get(draft.locationCode);
    if (warehouse !== undefined && locationId === undefined) {
      add(draft.rowNumber, {
        field: 'ubicacion',
        code: 'imports.unknown_location',
        message: `El almacén ${draft.warehouseCode} no tiene la ubicación ${draft.locationCode}`,
      });
    }
    if (variantId === undefined) {
      add(draft.rowNumber, {
        field: 'sku',
        code: 'imports.unknown_sku',
        message: 'El SKU no existe en el ERP o está archivado',
      });
    }
    if (warehouse === undefined || locationId === undefined || variantId === undefined) continue;
    if (refs.loaded.has(loadedKey(warehouse.id, variantId))) {
      add(draft.rowNumber, {
        field: 'sku',
        code: 'imports.stock_already_loaded',
        message: `El SKU ya tiene movimientos en el almacén ${draft.warehouseCode}: corrígelo con un ajuste`,
      });
      continue;
    }
    // Vacío y el código de la ubicación por defecto son la misma línea.
    const lineKey = [warehouse.id, locationId, variantId, draft.status].join('|');
    const previous = seen.get(lineKey);
    if (previous !== undefined) {
      add(draft.rowNumber, {
        field: 'ubicacion',
        code: 'imports.duplicate_line_in_file',
        message: `Repite la fila ${previous} (mismo almacén, ubicación, SKU y estado): súmalas en una`,
      });
      continue;
    }
    seen.set(lineKey, draft.rowNumber);
    candidates.push({ ...draft, warehouseId: warehouse.id, locationId, variantId });
  }

  const failedByGroup = new Map<string, number[]>();
  for (const rowNumber of [...errors.keys()].sort((a, b) => a - b)) {
    const group = parse.groups.get(rowNumber);
    if (group !== undefined) failedByGroup.set(group, [...(failedByGroup.get(group) ?? []), rowNumber]);
  }
  const lines: StockLine[] = [];
  for (const line of candidates) {
    const failed = failedByGroup.get(groupKey(line.warehouseCode, line.sku));
    if (failed === undefined) {
      lines.push(line);
      continue;
    }
    add(line.rowNumber, {
      field: null,
      code: 'imports.group_has_errors',
      message: `Otra fila del mismo SKU en el almacén tiene errores: ${failed.join(', ')}`,
    });
  }
  return { lines, errors };
}

/**
 * Un documento `initial_balance` por almacén, partido en varios si pasa de `maxLines` líneas.
 * Las líneas de un SKU nunca se separan (un segundo documento ya no admitiría su saldo inicial).
 */
export function planInitialStockDocuments(
  lines: readonly StockLine[],
  maxLines = MAX_DOCUMENT_LINES,
): StockDocumentPlan[] {
  const byWarehouse = new Map<string, Map<string, StockLine[]>>();
  for (const line of lines) {
    const skus = byWarehouse.get(line.warehouseId) ?? new Map<string, StockLine[]>();
    skus.set(line.variantId, [...(skus.get(line.variantId) ?? []), line]);
    byWarehouse.set(line.warehouseId, skus);
  }
  const plans: StockDocumentPlan[] = [];
  for (const skus of byWarehouse.values()) {
    let current: StockLine[] = [];
    for (const group of skus.values()) {
      if (current.length > 0 && current.length + group.length > maxLines) {
        plans.push(plan(current));
        current = [];
      }
      current.push(...group);
    }
    if (current.length > 0) plans.push(plan(current));
  }
  return plans;
}

function plan(lines: StockLine[]): StockDocumentPlan {
  return { warehouseId: lines[0]!.warehouseId, warehouseCode: lines[0]!.warehouseCode, lines };
}

/** Plantilla descargable: encabezados y filas de ejemplo. */
export function initialStockTemplateCsv(): string {
  return templateCsv(INITIAL_STOCK_COLUMNS, [
    'PRINCIPAL,,POLO-ROJ-S,Polo básico rojo S,24,18.50,',
    'PRINCIPAL,,POLO-ROJ-M,Polo básico rojo M,30,18.50,disponible',
    'PRINCIPAL,CUARENTENA,TAZA-001,Taza de cerámica,2,9.80,dañado',
  ]);
}

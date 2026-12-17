import { parseCsv } from './csv';
import {
  type INITIAL_STOCK_COLUMNS,
  initialStockTemplateCsv,
  loadedKey,
  MAX_QUANTITY,
  parseInitialStockRows,
  planInitialStockDocuments,
  readInitialStockSheet,
  resolveInitialStock,
  type StockLine,
  type StockReferences,
} from './initial-stock-sheet';
import { parseSoles, plainText, type SheetRow } from './sheet';

type Cells = Partial<Record<(typeof INITIAL_STOCK_COLUMNS)[number]['name'], string>>;

const rows = (...records: Cells[]): SheetRow<Cells>[] =>
  records.map((record, i) => ({ rowNumber: i + 2, record }));
const line = (record: Cells = {}): Cells => ({
  almacen: 'principal',
  sku: 'polo-s',
  cantidad: '10',
  costo_unitario: '18,50',
  ...record,
});
const codes = (errors: ReadonlyMap<number, readonly { code: string }[]>) =>
  Object.fromEntries([...errors].map(([row, list]) => [row, list.map((e) => e.code)]));

const REFS: StockReferences = {
  warehouses: new Map([
    [
      'PRINCIPAL',
      {
        id: 'w1',
        isActive: true,
        defaultLocationId: 'w1-general',
        locations: new Map([
          ['GENERAL', 'w1-general'],
          ['CUARENTENA', 'w1-q'],
        ]),
      },
    ],
    ['VIEJO', { id: 'w2', isActive: false, defaultLocationId: 'w2-general', locations: new Map() }],
  ]),
  variants: new Map([
    ['POLO-S', 'v1'],
    ['POLO-M', 'v2'],
    ['TAZA', 'v3'],
  ]),
  loaded: new Set([loadedKey('w1', 'v3')]),
};

describe('plantilla de stock inicial: lectura y filas', () => {
  it('exige los encabezados obligatorios', () => {
    const result = readInitialStockSheet([
      ['almacen', 'sku', 'costo_unitario'],
      ['A', 'B', '1'],
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'imports.invalid_header', details: { missing: ['cantidad'] } },
    });
  });

  it('la plantilla descargable se lee y valida sin errores', () => {
    const cells = parseCsv(initialStockTemplateCsv());
    if (!cells.ok) throw new Error('CSV inválido');
    const sheet = readInitialStockSheet(cells.value);
    if (!sheet.ok) throw new Error('plantilla inválida');
    const parse = parseInitialStockRows(sheet.value);
    expect(parse.errors.size).toBe(0);
    expect(parse.drafts.map((d) => d.status)).toEqual(['available', 'available', 'damaged']);
  });

  it('normaliza códigos y toma disponible y la ubicación por defecto si faltan', () => {
    const parse = parseInitialStockRows(
      rows(line(), line({ sku: 'polo-m', estado: 'Dañado', ubicacion: 'q-1' })),
    );
    expect(parse.drafts).toEqual([
      {
        rowNumber: 2,
        warehouseCode: 'PRINCIPAL',
        locationCode: null,
        sku: 'POLO-S',
        quantity: 10,
        unitCostCents: 1850,
        status: 'available',
      },
      expect.objectContaining({ rowNumber: 3, locationCode: 'Q-1', status: 'damaged' }),
    ]);
  });

  it('valida obligatorios, cantidad, costo y estado', () => {
    const parse = parseInitialStockRows(
      rows(
        {},
        line({ cantidad: '0' }),
        line({ cantidad: '1.5' }),
        line({ cantidad: String(MAX_QUANTITY + 1) }),
        line({ costo_unitario: 'abc' }),
        line({ costo_unitario: '0' }),
        line({ costo_unitario: '1000000.01' }),
        line({ estado: 'roto' }),
      ),
    );
    expect(codes(parse.errors)).toEqual({
      2: ['imports.required', 'imports.required', 'imports.required', 'imports.required'],
      3: ['imports.invalid_quantity'],
      4: ['imports.invalid_quantity'],
      5: ['imports.invalid_quantity'],
      6: ['imports.invalid_amount'],
      7: ['imports.invalid_amount'],
      8: ['imports.invalid_amount'],
      9: ['imports.invalid_stock_status'],
    });
    expect(parse.errors.get(7)![0]!.message).toBe('El costo unitario debe ser mayor que cero');
    expect(parse.drafts).toEqual([]);
  });

  it('avisa de las filas repetidas en el archivo', () => {
    const parse = parseInitialStockRows(rows(line(), line({ almacen: 'PRINCIPAL', cantidad: '3' })));
    expect(codes(parse.errors)).toEqual({ 3: ['imports.duplicate_line_in_file'] });
    expect(parse.errors.get(3)![0]!.message).toContain('fila 2');
  });
});

describe('plantilla de stock inicial: contra la BD', () => {
  const resolve = (...records: Cells[]) => resolveInitialStock(parseInitialStockRows(rows(...records)), REFS);

  it('resuelve almacén, ubicación y SKU', () => {
    const check = resolve(line(), line({ sku: 'POLO-M', ubicacion: 'cuarentena', estado: 'cuarentena' }));
    expect(check.errors.size).toBe(0);
    expect(check.lines.map((l) => [l.warehouseId, l.locationId, l.variantId, l.status])).toEqual([
      ['w1', 'w1-general', 'v1', 'available'],
      ['w1', 'w1-q', 'v2', 'quarantine'],
    ]);
  });

  it('rechaza almacenes desconocidos o inactivos, ubicaciones y SKUs que no existen y lo ya cargado', () => {
    const check = resolve(
      line({ almacen: 'NO-EXISTE' }),
      line({ almacen: 'VIEJO', ubicacion: 'X' }),
      line({ ubicacion: 'PASILLO-9' }),
      line({ sku: 'NADA' }),
      line({ sku: 'TAZA' }),
    );
    expect(codes(check.errors)).toEqual({
      2: ['imports.unknown_warehouse'],
      3: ['imports.inactive_warehouse', 'imports.unknown_location'],
      4: ['imports.unknown_location'],
      5: ['imports.unknown_sku'],
      6: ['imports.stock_already_loaded'],
    });
    expect(check.lines).toEqual([]);
  });

  it('vacío y el código de la ubicación por defecto son la misma línea (y el SKU falla entero)', () => {
    const check = resolve(line(), line({ ubicacion: 'GENERAL' }));
    expect(codes(check.errors)).toEqual({
      2: ['imports.group_has_errors'],
      3: ['imports.duplicate_line_in_file'],
    });
  });

  it('las filas de un SKU en un almacén se cargan o fallan juntas', () => {
    const check = resolve(
      line(),
      line({ ubicacion: 'CUARENTENA', estado: 'cuarentena', cantidad: 'x' }),
      line({ sku: 'POLO-M' }),
    );
    expect(codes(check.errors)).toEqual({
      2: ['imports.group_has_errors'],
      3: ['imports.invalid_quantity'],
    });
    expect(check.errors.get(2)![0]!.message).toContain('3');
    expect(check.lines.map((l) => l.sku)).toEqual(['POLO-M']);
  });
});

describe('plan de documentos de saldo inicial', () => {
  const stock = (rowNumber: number, warehouseId: string, variantId: string): StockLine => ({
    rowNumber,
    warehouseId,
    warehouseCode: warehouseId.toUpperCase(),
    locationId: `${warehouseId}-general`,
    variantId,
    sku: variantId.toUpperCase(),
    locationCode: null,
    quantity: 1,
    unitCostCents: 100,
    status: 'available',
  });

  it('un documento por almacén, partido sin separar las líneas de un SKU', () => {
    const plans = planInitialStockDocuments(
      [
        stock(2, 'a', 'v1'),
        stock(3, 'b', 'v1'),
        stock(4, 'a', 'v2'),
        stock(5, 'a', 'v1'),
        stock(6, 'a', 'v3'),
      ],
      3,
    );
    expect(plans.map((p) => [p.warehouseCode, p.lines.map((l) => l.rowNumber)])).toEqual([
      ['A', [2, 5, 4]],
      ['A', [6]],
      ['B', [3]],
    ]);
  });

  it('un SKU con más líneas que el tope va solo en su documento', () => {
    const plans = planInitialStockDocuments(
      [stock(2, 'a', 'v1'), stock(3, 'a', 'v1'), stock(4, 'a', 'v2')],
      1,
    );
    expect(plans.map((p) => p.lines.length)).toEqual([2, 1]);
  });
});

describe('utilidades de las plantillas', () => {
  it('parseSoles nombra el monto en el error de cero', () => {
    expect(parseSoles('0', false, 'El costo')).toMatchObject({
      ok: false,
      error: { message: 'El costo debe ser mayor que cero' },
    });
    expect(parseSoles('0')).toMatchObject({
      ok: false,
      error: { message: 'El precio debe ser mayor que cero' },
    });
  });

  it('plainText quita tildes, espacios y mayúsculas', () => {
    expect(plainText('  DAÑADO ')).toBe('danado');
  });
});

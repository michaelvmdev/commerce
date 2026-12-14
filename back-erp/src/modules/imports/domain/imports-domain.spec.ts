import { decodeText, detectDelimiter, parseCsv } from './csv';
import {
  MAX_IMPORT_ROWS,
  PRODUCT_COLUMNS,
  parseSoles,
  productError,
  productTemplateCsv,
  readProductSheet,
  type SheetRow,
  validateProductRows,
} from './product-sheet';

const HEADER = PRODUCT_COLUMNS.map((c) => c.name);

function sheet(...lines: Record<string, string>[]): SheetRow[] {
  const cells = [HEADER, ...lines.map((line) => HEADER.map((name) => line[name] ?? ''))];
  const rows = readProductSheet(cells);
  if (!rows.ok) throw new Error(rows.error.code);
  return rows.value;
}

describe('CSV', () => {
  it('decodifica UTF-8 con BOM y Windows-1252 (el CSV clásico de Excel)', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3, 0xb1]))).toBe('añ');
    expect(decodeText(new Uint8Array([0x61, 0xf1, 0xe9]))).toBe('añé');
  });

  it('detecta el separador fuera de comillas', () => {
    expect(detectDelimiter('a;b;"c,d,e"\n1,2')).toBe(';');
    expect(detectDelimiter('a\tb\tc')).toBe('\t');
    expect(detectDelimiter('solo')).toBe(',');
  });

  it('lee comillas, comillas dobladas, saltos dentro de celdas y CRLF', () => {
    expect(parseCsv('a,"b ""x"", y"\r\n"1\n2",3\n\n4,')).toEqual({
      ok: true,
      value: [['a', 'b "x", y'], ['1\n2', '3'], [''], ['4', '']],
    });
    expect(parseCsv('a,"b\nc')).toMatchObject({
      ok: false,
      error: { code: 'imports.csv_unclosed_quote', details: { line: 1 } },
    });
  });
});

describe('plantilla de productos', () => {
  it('acepta encabezados con tildes, mayúsculas o espacios y numera las filas como Excel', () => {
    const rows = readProductSheet([
      ['Nombre', 'SKU', 'Código barras', ''],
      ['Taza', 'taza-1', '', 'ignorado'],
      ['', '', '', ''],
      ['Plato', 'PL-1', '', ''],
    ]);
    expect(rows).toEqual({
      ok: true,
      value: [
        { rowNumber: 2, record: { nombre: 'Taza', sku: 'taza-1' } },
        { rowNumber: 4, record: { nombre: 'Plato', sku: 'PL-1' } },
      ],
    });
  });

  it('rechaza encabezados desconocidos, faltantes o repetidos, archivos vacíos y demasiadas filas', () => {
    expect(readProductSheet([['nombre', 'precio_venta']])).toMatchObject({
      ok: false,
      error: { code: 'imports.invalid_header', details: { unknown: ['precio_venta'], missing: ['sku'] } },
    });
    expect(readProductSheet([['nombre', 'sku', 'SKU']])).toMatchObject({
      ok: false,
      error: { code: 'imports.duplicated_columns' },
    });
    expect(
      readProductSheet([
        ['nombre', 'sku'],
        [' ', ''],
      ]),
    ).toMatchObject({
      ok: false,
      error: { code: 'imports.empty_file' },
    });
    expect(readProductSheet([])).toMatchObject({ ok: false, error: { code: 'imports.invalid_header' } });
    const many = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => ['X', `SKU-${i}`]);
    expect(readProductSheet([['nombre', 'sku'], ...many])).toMatchObject({
      ok: false,
      error: { code: 'imports.too_many_rows' },
    });
  });

  it('la plantilla descargable se lee y valida sin errores', () => {
    const cells = parseCsv(productTemplateCsv());
    const rows = cells.ok ? readProductSheet(cells.value) : null;
    const result = validateProductRows(rows!.ok ? rows!.value : []);
    expect(result.errors.size).toBe(0);
    expect(result.products.map((p) => [p.kind, p.variants.length, p.categoryCode])).toEqual([
      ['variant', 2, 'ROPA'],
      ['simple', 1, null],
    ]);
  });
});

describe('montos en soles', () => {
  it.each([
    ['49.90', 4990],
    ['49,9', 4990],
    ['S/ 1,299.00', 129_900],
    ['s/.1.299,50', 129_950],
    ['1,234', 123_400],
    ['7', 700],
  ])('%s → %d céntimos', (raw, cents) => {
    expect(parseSoles(raw)).toEqual({ ok: true, value: cents });
  });

  it.each(['abc', '-5', '1,2,3', '1.234,567.8', '12.345.67,8', '1,23.45', '10000000000'])(
    'rechaza %s',
    (raw) => {
      expect(parseSoles(raw)).toMatchObject({ ok: false, error: { code: 'imports.invalid_amount' } });
    },
  );

  it('el cero solo vale donde se permite (precio mínimo)', () => {
    expect(parseSoles('0')).toMatchObject({ ok: false });
    expect(parseSoles('0,00', true)).toEqual({ ok: true, value: 0 });
  });
});

describe('validación y agrupación de filas', () => {
  it('agrupa por grupo, normaliza y aplica valores por defecto', () => {
    const { products, errors } = validateProductRows(
      sheet(
        {
          grupo: 'polo',
          nombre: 'Polo',
          categoria: 'ropa',
          sku: 'p-s',
          opcion_1: 'Talla',
          valor_1: 'S',
          precio: '49.90',
        },
        { grupo: 'POLO', nombre: 'polo ', sku: 'p-m', opcion_1: 'Talla', valor_1: 'M', vendible: 'No' },
        {
          nombre: 'Taza',
          sku: 't-1',
          afectacion_igv: 'Exonerado',
          peso_gramos: '350',
          precio_minimo: '0',
          precio: '5',
        },
      ),
    );
    expect(errors.size).toBe(0);
    expect(products).toHaveLength(2);
    expect(products[0]).toMatchObject({
      name: 'Polo',
      categoryCode: 'ROPA',
      kind: 'variant',
      variants: [
        { rowNumber: 2, sku: 'P-S', optionValues: { Talla: 'S' }, isSellable: true, priceCents: 4990 },
        { rowNumber: 3, sku: 'P-M', isSellable: false, priceCents: null, taxCategory: 'gravado' },
      ],
    });
    expect(products[1]).toMatchObject({
      kind: 'simple',
      variants: [{ taxCategory: 'exonerado', weightGrams: 350, priceCents: 500, minimumPriceCents: 0 }],
    });
  });

  it('informa cada error en su fila y deja fuera el producto entero', () => {
    const { products, errors } = validateProductRows(
      sheet(
        { grupo: 'G', nombre: 'Polo', sku: 'A-1', opcion_1: 'Talla', precio: '10', precio_minimo: '20' },
        { grupo: 'G', nombre: 'Otro nombre', sku: 'A-2', opcion_1: 'Talla', valor_1: 'M' },
        { grupo: 'H', nombre: 'Gorro', sku: 'a-1' },
        { nombre: 'Taza', sku: 'T', vendible: 'quizá', afectacion_igv: 'libre', peso_gramos: '1.5' },
        { nombre: 'Plato', sku: 'P', precio_minimo: '1' },
        { nombre: 'Vaso', sku: 'V', opcion_1: 'Color', valor_1: 'Azul', opcion_2: 'color', valor_2: 'Rojo' },
        { grupo: 'J', sku: 'J-1', precio: 'gratis' },
        { grupo: 'K', nombre: 'Bolso', sku: 'K-1', valor_2: 'x' },
        { grupo: 'K', nombre: 'Bolso', sku: 'K-2' },
      ),
    );
    expect(products).toEqual([]);
    const codes = (row: number) => errors.get(row)?.map((e) => `${e.field}:${e.code}`);
    expect(codes(2)).toEqual([
      'valor_1:imports.incomplete_option',
      'precio_minimo:imports.minimum_above_price',
    ]);
    expect(codes(3)).toEqual(['nombre:imports.inconsistent_product_field']);
    expect(codes(4)).toEqual(['sku:imports.duplicate_sku_in_file']);
    expect(codes(5)).toEqual([
      'afectacion_igv:imports.invalid_tax_category',
      'vendible:imports.invalid_boolean',
      'peso_gramos:imports.invalid_integer',
    ]);
    expect(codes(6)).toEqual(['precio_minimo:imports.minimum_without_price']);
    expect(codes(7)).toEqual(['opcion_2:imports.repeated_option']);
    expect(codes(8)).toEqual(['precio:imports.invalid_amount', 'nombre:imports.required']);
    expect(codes(9)).toEqual(['opcion_2:imports.incomplete_option']);
    expect(codes(10)).toEqual(['null:imports.group_has_errors']);
    expect(errors.get(10)![0]!.message).toContain('9');
  });

  it('productError marca todas las filas del producto', () => {
    const { products } = validateProductRows(
      sheet(
        { grupo: 'G', nombre: 'Polo', sku: 'A', opcion_1: 'T', valor_1: 'S' },
        { grupo: 'G', nombre: 'Polo', sku: 'B', opcion_1: 'T', valor_1: 'M' },
      ),
    );
    const error = { field: null, code: 'x', message: 'y' };
    expect([...productError(products[0]!, error).keys()]).toEqual([2, 3]);
  });
});

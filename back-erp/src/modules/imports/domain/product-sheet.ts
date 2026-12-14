import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Plantilla CSV de productos (doc 17 §3.9): una fila por variante (SKU). Las filas con el mismo
 * `grupo` forman un producto con variantes; una fila sin `grupo` es un producto por sí sola.
 * Los encabezados van en español y minúsculas porque el archivo lo llena el negocio en Excel.
 */
export const PRODUCT_COLUMNS = [
  { name: 'grupo', required: false, help: 'Agrupa las variantes de un mismo producto (p. ej. POLO-BASICO)' },
  {
    name: 'nombre',
    required: true,
    help: 'Nombre del producto; en un grupo, en la primera fila (las demás: vacío o igual)',
  },
  { name: 'descripcion', required: false, help: 'Descripción interna del producto' },
  { name: 'categoria', required: false, help: 'Código de una categoría existente del ERP' },
  { name: 'marca', required: false, help: 'Nombre de una marca existente' },
  { name: 'sku', required: true, help: 'Código único de la variante (se guarda en mayúsculas)' },
  { name: 'nombre_variante', required: false, help: 'Por defecto: nombre + valores de las opciones' },
  { name: 'opcion_1', required: false, help: 'Nombre de la opción (p. ej. Color)' },
  { name: 'valor_1', required: false, help: 'Valor de la opción (p. ej. Rojo)' },
  { name: 'opcion_2', required: false, help: '' },
  { name: 'valor_2', required: false, help: '' },
  { name: 'opcion_3', required: false, help: '' },
  { name: 'valor_3', required: false, help: '' },
  { name: 'codigo_barras', required: false, help: 'GTIN (EAN-13, UPC…) con dígito verificador' },
  { name: 'afectacion_igv', required: false, help: 'gravado (por defecto), exonerado o inafecto' },
  { name: 'vendible', required: false, help: 'si (por defecto) o no' },
  { name: 'peso_gramos', required: false, help: 'Entero' },
  { name: 'precio', required: false, help: 'Precio de venta en soles con IGV: 49.90 o 49,90' },
  { name: 'precio_minimo', required: false, help: 'Precio mínimo autorizado (≤ precio)' },
] as const;

export type ProductColumn = (typeof PRODUCT_COLUMNS)[number]['name'];
export type ProductRecord = Partial<Record<ProductColumn, string>>;

/** Tope por archivo: la ejecución corre dentro de una función de Vercel (duración limitada). */
export const MAX_IMPORT_ROWS = 1000;
const OPTION_SLOTS = [1, 2, 3] as const;
const PRODUCT_FIELDS = ['nombre', 'descripcion', 'categoria', 'marca'] as const;
const TAX_CATEGORIES = ['gravado', 'exonerado', 'inafecto'] as const;
const YES = ['si', 'sí', 's', 'true', '1', 'x'];
const NO = ['no', 'n', 'false', '0'];

export interface RowError {
  readonly field: ProductColumn | null;
  readonly code: string;
  readonly message: string;
}

/** Fila leída: el registro original (para mostrarlo) y su número en la hoja (encabezado = 1). */
export interface SheetRow {
  readonly rowNumber: number;
  readonly record: ProductRecord;
}

export interface VariantDraft {
  readonly rowNumber: number;
  readonly sku: string;
  readonly name: string | null;
  readonly optionValues: Record<string, string>;
  readonly barcode: string | null;
  readonly taxCategory: (typeof TAX_CATEGORIES)[number];
  readonly isSellable: boolean;
  readonly weightGrams: number | null;
  readonly priceCents: number | null;
  readonly minimumPriceCents: number | null;
}

export interface ProductDraft {
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly categoryCode: string | null;
  readonly brandName: string | null;
  readonly kind: 'simple' | 'variant';
  readonly variants: readonly VariantDraft[];
}

/** Resultado de validar la hoja: productos listos y errores por número de fila. */
export interface SheetValidation {
  readonly products: readonly ProductDraft[];
  readonly errors: ReadonlyMap<number, readonly RowError[]>;
}

// ─── Lectura de la hoja ──────────────────────────────────────────────────────

/** Encabezados conocidos y obligatorios; descarta filas totalmente vacías. */
export function readProductSheet(cells: readonly (readonly string[])[]): Result<SheetRow[], DomainError> {
  const header = (cells[0] ?? []).map((name) => normalizeHeader(name));
  const known = new Set<string>(PRODUCT_COLUMNS.map((column) => column.name));
  const unknown = header.filter((name) => name !== '' && !known.has(name));
  const missing = PRODUCT_COLUMNS.filter((c) => c.required && !header.includes(c.name)).map((c) => c.name);
  if (unknown.length > 0 || missing.length > 0) {
    return err(
      DomainError.validation('imports.invalid_header', 'Los encabezados no coinciden con la plantilla', {
        unknown,
        missing,
        expected: PRODUCT_COLUMNS.map((column) => column.name),
      }),
    );
  }
  const duplicated = header.filter((name, i) => name !== '' && header.indexOf(name) !== i);
  if (duplicated.length > 0) {
    return err(
      DomainError.validation('imports.duplicated_columns', 'Hay columnas repetidas', { columns: duplicated }),
    );
  }

  const rows: SheetRow[] = [];
  cells.slice(1).forEach((line, index) => {
    if (line.every((cell) => cell.trim() === '')) return;
    const record: ProductRecord = {};
    header.forEach((name, column) => {
      const value = line[column]?.trim() ?? '';
      if (name !== '' && value !== '') record[name as ProductColumn] = value;
    });
    rows.push({ rowNumber: index + 2, record });
  });
  if (rows.length === 0) {
    return err(DomainError.validation('imports.empty_file', 'El archivo no tiene filas de datos'));
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    return err(
      DomainError.validation('imports.too_many_rows', `El archivo admite hasta ${MAX_IMPORT_ROWS} filas`, {
        rows: rows.length,
        max: MAX_IMPORT_ROWS,
      }),
    );
  }
  return ok(rows);
}

function normalizeHeader(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[\s-]+/g, '_');
}

// ─── Validación de filas y agrupación ────────────────────────────────────────

/**
 * Valida cada fila, agrupa las variantes por producto y comprueba la coherencia del grupo.
 * Si una fila de un grupo tiene errores, el producto entero queda fuera (no se crea a medias).
 */
export function validateProductRows(rows: readonly SheetRow[]): SheetValidation {
  const errors = new Map<number, RowError[]>();
  const addError = (rowNumber: number, error: RowError) => {
    errors.set(rowNumber, [...(errors.get(rowNumber) ?? []), error]);
  };

  const groups = new Map<string, { row: SheetRow; variant: VariantDraft | null }[]>();
  const firstRowBySku = new Map<string, number>();
  for (const row of rows) {
    const parsed = parseVariant(row);
    parsed.errors.forEach((error) => addError(row.rowNumber, error));
    // Aunque la fila tenga otros errores: así se avisa también en la que repite el SKU.
    const sku = row.record.sku?.toUpperCase();
    if (sku !== undefined) {
      const previous = firstRowBySku.get(sku);
      if (previous === undefined) firstRowBySku.set(sku, row.rowNumber);
      else {
        addError(row.rowNumber, {
          field: 'sku',
          code: 'imports.duplicate_sku_in_file',
          message: `El SKU ya aparece en la fila ${previous}`,
        });
      }
    }
    const key = row.record.grupo ? `grupo:${row.record.grupo.toUpperCase()}` : `fila:${row.rowNumber}`;
    groups.set(key, [...(groups.get(key) ?? []), { row, variant: parsed.variant }]);
  }

  const products: ProductDraft[] = [];
  for (const [key, members] of groups) {
    const first = members[0]!.row.record;
    // Los datos del producto van en la primera fila del grupo; las demás pueden dejarlos vacíos.
    if (first.nombre === undefined) {
      addError(members[0]!.row.rowNumber, {
        field: 'nombre',
        code: 'imports.required',
        message: first.grupo
          ? 'La primera fila del grupo debe llevar el nombre del producto'
          : 'El nombre es obligatorio',
      });
    }
    for (const { row } of members.slice(1)) {
      for (const field of PRODUCT_FIELDS) {
        const value = row.record[field];
        if (value !== undefined && !sameText(value, first[field])) {
          addError(row.rowNumber, {
            field,
            code: 'imports.inconsistent_product_field',
            message: `Debe coincidir con la fila ${members[0]!.row.rowNumber} del mismo grupo (o quedar vacío)`,
          });
        }
      }
    }
    const failed = members.filter(({ row }) => errors.has(row.rowNumber)).map(({ row }) => row.rowNumber);
    if (failed.length > 0) {
      for (const { row } of members) {
        if (!errors.has(row.rowNumber)) {
          addError(row.rowNumber, {
            field: null,
            code: 'imports.group_has_errors',
            message: `Otra fila del mismo producto tiene errores: ${failed.join(', ')}`,
          });
        }
      }
      continue;
    }
    const variants = members.map(({ variant }) => variant!);
    products.push({
      key,
      name: first.nombre!,
      description: first.descripcion ?? null,
      categoryCode: first.categoria?.toUpperCase() ?? null,
      brandName: first.marca ?? null,
      kind:
        variants.length === 1 && Object.keys(variants[0]!.optionValues).length === 0 ? 'simple' : 'variant',
      variants,
    });
  }
  return { products, errors };
}

/** Marca con el mismo error todas las filas de un producto (reglas del dominio o de la BD). */
export function productError(product: ProductDraft, error: RowError): Map<number, RowError[]> {
  return new Map(product.variants.map((variant) => [variant.rowNumber, [error]]));
}

function parseVariant(row: SheetRow): { variant: VariantDraft | null; errors: RowError[] } {
  const r = row.record;
  const errors: RowError[] = [];
  const fail = (field: ProductColumn, code: string, message: string) => errors.push({ field, code, message });

  if (r.sku === undefined) fail('sku', 'imports.required', 'El SKU es obligatorio');

  const optionValues: Record<string, string> = {};
  for (const slot of OPTION_SLOTS) {
    const name = r[`opcion_${slot}`];
    const value = r[`valor_${slot}`];
    if ((name === undefined) !== (value === undefined)) {
      fail(
        name === undefined ? `opcion_${slot}` : `valor_${slot}`,
        'imports.incomplete_option',
        'Cada opción necesita nombre y valor',
      );
    } else if (name !== undefined && value !== undefined) {
      if (Object.keys(optionValues).some((existing) => sameText(existing, name))) {
        fail(`opcion_${slot}`, 'imports.repeated_option', `La opción «${name}» está repetida`);
      } else optionValues[name] = value;
    }
  }

  const taxRaw = r.afectacion_igv?.toLowerCase() ?? 'gravado';
  const taxCategory = (TAX_CATEGORIES as readonly string[]).includes(taxRaw)
    ? (taxRaw as VariantDraft['taxCategory'])
    : null;
  if (taxCategory === null) {
    fail('afectacion_igv', 'imports.invalid_tax_category', 'Use gravado, exonerado o inafecto');
  }

  const sellableRaw = r.vendible?.toLowerCase();
  const isSellable = sellableRaw === undefined || YES.includes(sellableRaw);
  if (sellableRaw !== undefined && !YES.includes(sellableRaw) && !NO.includes(sellableRaw)) {
    fail('vendible', 'imports.invalid_boolean', 'Use «si» o «no»');
  }

  let weightGrams: number | null = null;
  if (r.peso_gramos !== undefined) {
    weightGrams = /^\d{1,7}$/.test(r.peso_gramos) ? Number(r.peso_gramos) : null;
    if (weightGrams === null) fail('peso_gramos', 'imports.invalid_integer', 'Debe ser un entero de gramos');
  }

  const price = r.precio === undefined ? ok(null) : parseSoles(r.precio);
  if (!price.ok) fail('precio', price.error.code, price.error.message);
  const minimum = r.precio_minimo === undefined ? ok(null) : parseSoles(r.precio_minimo, true);
  if (!minimum.ok) fail('precio_minimo', minimum.error.code, minimum.error.message);
  if (price.ok && minimum.ok && minimum.value !== null) {
    if (price.value === null) {
      fail('precio_minimo', 'imports.minimum_without_price', 'El precio mínimo necesita un precio');
    } else if (minimum.value > price.value) {
      fail('precio_minimo', 'imports.minimum_above_price', 'El precio mínimo no puede superar al precio');
    }
  }

  if (errors.length > 0) return { variant: null, errors };
  return {
    variant: {
      rowNumber: row.rowNumber,
      sku: r.sku!.toUpperCase(),
      name: r.nombre_variante ?? null,
      optionValues,
      barcode: r.codigo_barras ?? null,
      taxCategory: taxCategory!,
      isSellable,
      weightGrams,
      priceCents: price.ok ? price.value : null,
      minimumPriceCents: minimum.ok ? minimum.value : null,
    },
    errors,
  };
}

/**
 * Soles → céntimos sin pasar por coma flotante. Acepta `49.90`, `49,90`, `S/ 1,299.00` y
 * `1.299,00` (el último separador es el decimal si le siguen 1 o 2 dígitos).
 */
export function parseSoles(raw: string, allowZero = false): Result<number, DomainError> {
  const invalid = () =>
    err(
      DomainError.validation(
        'imports.invalid_amount',
        'Monto inválido: use soles con hasta 2 decimales (49.90 o 49,90)',
      ),
    );
  const text = raw
    .trim()
    .replace(/^s\/\.?/i, '')
    .replace(/\s/g, '');
  if (!/^\d[\d.,]*$/.test(text)) return invalid();
  const lastSeparator = Math.max(text.lastIndexOf('.'), text.lastIndexOf(','));
  let integer = text;
  let decimals = '';
  if (lastSeparator !== -1 && /^\d{1,2}$/.test(text.slice(lastSeparator + 1))) {
    integer = text.slice(0, lastSeparator);
    decimals = text.slice(lastSeparator + 1);
  }
  const thousands = /^\d{1,3}([.,]\d{3})*$/;
  if (/[.,]/.test(integer)) {
    if (!thousands.test(integer) || new Set(integer.replace(/\d/g, '')).size > 1) return invalid();
    integer = integer.replace(/[.,]/g, '');
  }
  if (!/^\d{1,9}$/.test(integer)) return invalid();
  const cents = Number(integer) * 100 + Number(decimals.padEnd(2, '0'));
  if (cents === 0 && !allowZero) {
    return err(DomainError.validation('imports.invalid_amount', 'El precio debe ser mayor que cero'));
  }
  return ok(cents);
}

function sameText(a: string, b: string | undefined): boolean {
  return b !== undefined && a.trim().toLocaleLowerCase('es') === b.trim().toLocaleLowerCase('es');
}

/** Plantilla descargable: encabezados y dos productos de ejemplo. */
export function productTemplateCsv(): string {
  const header = PRODUCT_COLUMNS.map((column) => column.name).join(',');
  const examples = [
    'POLO-BASICO,Polo básico,Polo de algodón pima,ROPA,Marca Perú,POLO-ROJ-S,,Color,Rojo,Talla,S,,,,gravado,si,180,49.90,',
    'POLO-BASICO,Polo básico,,,,POLO-ROJ-M,,Color,Rojo,Talla,M,,,,gravado,si,180,49.90,',
    ',Taza de cerámica,,,,TAZA-001,,,,,,,,7751271002141,gravado,si,350,25.00,20.00',
  ];
  return `${[header, ...examples].join('\r\n')}\r\n`;
}

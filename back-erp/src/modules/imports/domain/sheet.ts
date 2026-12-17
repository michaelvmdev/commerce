import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Piezas comunes a todas las plantillas CSV de `imports`: encabezados en español y minúsculas
 * (el archivo lo llena el negocio en Excel), filas numeradas como en la hoja y errores por fila.
 */

/** Tope por archivo: la ejecución corre dentro de una función de Vercel (duración limitada). */
export const MAX_IMPORT_ROWS = 1000;

export interface SheetColumn {
  readonly name: string;
  readonly required: boolean;
  readonly help: string;
}

/** Celdas no vacías de una fila, por nombre de columna. */
export type SheetRecord = Readonly<Partial<Record<string, string>>>;

/** Fila leída: el registro original (para mostrarlo) y su número en la hoja (encabezado = 1). */
export interface SheetRow<R extends SheetRecord = SheetRecord> {
  readonly rowNumber: number;
  readonly record: R;
}

export interface RowError {
  /** Columna con el problema (null si es de la fila entera). */
  readonly field: string | null;
  readonly code: string;
  readonly message: string;
}

/** Encabezados conocidos y obligatorios; descarta filas totalmente vacías. */
export function readSheet<C extends readonly SheetColumn[]>(
  cells: readonly (readonly string[])[],
  columns: C,
): Result<SheetRow<Partial<Record<C[number]['name'], string>>>[], DomainError> {
  const header = (cells[0] ?? []).map((name) => normalizeHeader(name));
  const known = new Set<string>(columns.map((column) => column.name));
  const unknown = header.filter((name) => name !== '' && !known.has(name));
  const missing = columns.filter((c) => c.required && !header.includes(c.name)).map((c) => c.name);
  if (unknown.length > 0 || missing.length > 0) {
    return err(
      DomainError.validation('imports.invalid_header', 'Los encabezados no coinciden con la plantilla', {
        unknown,
        missing,
        expected: columns.map((column) => column.name),
      }),
    );
  }
  const duplicated = header.filter((name, i) => name !== '' && header.indexOf(name) !== i);
  if (duplicated.length > 0) {
    return err(
      DomainError.validation('imports.duplicated_columns', 'Hay columnas repetidas', { columns: duplicated }),
    );
  }

  const rows: SheetRow<Partial<Record<C[number]['name'], string>>>[] = [];
  cells.slice(1).forEach((line, index) => {
    if (line.every((cell) => cell.trim() === '')) return;
    const record: Partial<Record<string, string>> = {};
    header.forEach((name, column) => {
      const value = line[column]?.trim() ?? '';
      if (name !== '' && value !== '') record[name] = value;
    });
    rows.push({ rowNumber: index + 2, record: record as Partial<Record<C[number]['name'], string>> });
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

/** Texto sin tildes y en minúsculas, para comparar valores que el negocio escribe a mano. */
export function plainText(value: string): string {
  return value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Soles → céntimos sin pasar por coma flotante. Acepta `49.90`, `49,90`, `S/ 1,299.00` y
 * `1.299,00` (el último separador es el decimal si le siguen 1 o 2 dígitos). `subject` nombra
 * el monto en el mensaje de «debe ser mayor que cero».
 */
export function parseSoles(
  raw: string,
  allowZero = false,
  subject = 'El precio',
): Result<number, DomainError> {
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
    return err(DomainError.validation('imports.invalid_amount', `${subject} debe ser mayor que cero`));
  }
  return ok(cents);
}

/** Plantilla descargable: encabezados y filas de ejemplo, con saltos de línea de Windows (Excel). */
export function templateCsv(columns: readonly SheetColumn[], examples: readonly string[]): string {
  const header = columns.map((column) => column.name).join(',');
  return `${[header, ...examples].join('\r\n')}\r\n`;
}

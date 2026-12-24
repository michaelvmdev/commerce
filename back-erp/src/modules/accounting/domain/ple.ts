/**
 * Libros electrónicos del **PLE** de SUNAT (doc 16 §10, fase B): Libro Diario (formato 5.1) y
 * Libro Mayor (6.1) como texto con campos separados por `|`. Puro: sin infraestructura.
 *
 * ⚠️ Estructura armada con el anexo 2 de la R. S. 286-2009/SUNAT y sus modificatorias: validar
 * con el validador del PLE y con el contador antes de presentar (en especial los campos 5, 11, 12,
 * 17 y 20, y si el libro debe ir en ANSI).
 */
export const PLE_BOOKS = { diario: '050100', mayor: '060100' } as const;
export type PleBook = keyof typeof PLE_BOOKS;

export function isPleBook(value: string): value is PleBook {
  return Object.hasOwn(PLE_BOOKS, value);
}

export interface PleRow {
  /** 0 = apertura, 1–12, 13 = cierre. */
  readonly month: number;
  readonly journalCode: string;
  readonly cuo: string;
  readonly entryDate: string;
  readonly entryDescription: string;
  readonly lineNumber: number;
  readonly lineDescription: string | null;
  readonly accountCode: string;
  readonly costCenter: string | null;
  readonly currency: string;
  readonly thirdPartyDocType: string | null;
  readonly thirdPartyDocNumber: string | null;
  readonly documentTypeCode: string | null;
  readonly documentSeries: string | null;
  readonly documentNumber: string | null;
  readonly documentDate: string | null;
  readonly dueDate: string | null;
  readonly debitCents: number;
  readonly creditCents: number;
}

/**
 * `LE` + RUC + `AAAAMM00` + libro + oportunidad `00` + con información (1/0) + contenido de la
 * empresa (1) + moneda soles (1) + generado por el PLE (1).
 */
export function pleFileName(input: {
  readonly ruc: string;
  readonly year: number;
  readonly month: number;
  readonly book: PleBook;
  readonly hasData: boolean;
}): string {
  const mm = String(input.month).padStart(2, '0');
  return `LE${input.ruc}${input.year}${mm}00${PLE_BOOKS[input.book]}00${input.hasData ? 1 : 0}111.txt`;
}

/** Apertura `A`, cierre `C`, movimiento del mes `M`, seguido del número de línea. */
export function pleCorrelative(row: Pick<PleRow, 'month' | 'journalCode' | 'lineNumber'>): string {
  const prefix =
    row.month === 0 || row.journalCode === 'APE'
      ? 'A'
      : row.month === 13 || row.journalCode === 'CIE'
        ? 'C'
        : 'M';
  return `${prefix}${row.lineNumber}`;
}

const dmy = (iso: string | null): string =>
  iso === null ? '' : `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function amount(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** El texto del PLE no admite `|` ni saltos de línea; la glosa va hasta 200 caracteres. */
function text(value: string | null, max: number): string {
  if (value === null) return '';
  return value
    .replace(/[|\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, max);
}

function fields(row: PleRow, year: number, month: number, structured: string): string[] {
  return [
    `${year}${String(month).padStart(2, '0')}00`,
    text(row.cuo, 40),
    pleCorrelative(row),
    row.accountCode,
    '',
    text(row.costCenter, 24),
    row.currency,
    row.thirdPartyDocType ?? '',
    text(row.thirdPartyDocNumber, 15),
    row.documentTypeCode ?? '00',
    text(row.documentSeries, 20),
    text(row.documentNumber, 20),
    dmy(row.entryDate),
    dmy(row.dueDate),
    dmy(row.documentDate ?? row.entryDate),
    text(row.lineDescription ?? row.entryDescription, 200),
    '',
    amount(row.debitCents),
    amount(row.creditCents),
    structured,
    '1',
  ];
}

const join = (lines: readonly string[][]): string =>
  lines.map((line) => `${line.join('|')}|`).join('\r\n') + (lines.length > 0 ? '\r\n' : '');

/** Libro Diario 5.1: en el orden de los asientos (diario, número, línea). */
export function pleJournal(rows: readonly PleRow[], year: number, month: number): string {
  return join(rows.map((row) => fields(row, year, month, '')));
}

/**
 * Libro Mayor 6.1: las mismas líneas por cuenta y fecha; el dato estructurado enlaza cada línea con
 * su registro del Libro Diario (`050100&periodo&CUO&correlativo`).
 */
export function pleLedger(rows: readonly PleRow[], year: number, month: number): string {
  const period = `${year}${String(month).padStart(2, '0')}00`;
  const sorted = [...rows].sort(
    (a, b) =>
      a.accountCode.localeCompare(b.accountCode) ||
      a.entryDate.localeCompare(b.entryDate) ||
      a.cuo.localeCompare(b.cuo) ||
      a.lineNumber - b.lineNumber,
  );
  return join(
    sorted.map((row) =>
      fields(row, year, month, `${PLE_BOOKS.diario}&${period}&${text(row.cuo, 40)}&${pleCorrelative(row)}`),
    ),
  );
}

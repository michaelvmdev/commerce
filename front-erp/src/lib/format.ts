/** Formatos de Perú: soles con `Intl` (es-PE) y fechas en America/Lima. */
const LOCALE = 'es-PE';
const TIME_ZONE = 'America/Lima';

const money = new Map<string, Intl.NumberFormat>();

/** Céntimos → «S/ 1,249.90» (o «US$ 10.00» en dólares). */
export function formatMoney(cents: number | null | undefined, currency = 'PEN'): string {
  if (cents === null || cents === undefined) return '—';
  let format = money.get(currency);
  if (format === undefined) {
    format = new Intl.NumberFormat(LOCALE, { style: 'currency', currency });
    money.set(currency, format);
  }
  return format.format(cents / 100);
}

const dateTime = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dateOnly = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

function toDate(value: string | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** «26/12/2026, 09:30» en hora de Lima. */
export function formatDateTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  return date === null ? '—' : dateTime.format(date);
}

/** «26/12/2026» en fecha de Lima (las fechas `AAAA-MM-DD` del backend se muestran tal cual). */
export function formatDate(value: string | Date | null | undefined): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-');
    return `${day}/${month}/${year}`;
  }
  const date = toDate(value);
  return date === null ? '—' : dateOnly.format(date);
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 }).format(value)} %`;
}

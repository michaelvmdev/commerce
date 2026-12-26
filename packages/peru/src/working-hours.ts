import { type IsoDate } from './business-days';

/**
 * Horario de atención en hora de Lima (UTC−5, sin horario de verano): un tramo por día de la
 * semana (`mon` … `sun`, `["HH:MM", "HH:MM"]`, inicio inclusivo y fin exclusivo). Un día sin
 * tramo está cerrado; los feriados (`holidays`) también. Uso: SLA de los tickets de soporte
 * (doc 21 §5).
 */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export type WorkingSchedule = Readonly<Partial<Record<Weekday, readonly [string, string]>>>;

const WEEKDAYS: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const LIMA_OFFSET_MS = 5 * 3_600_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** Tope de búsqueda: más de 3 años sin un tramo abierto (p. ej. todo feriado) es un error. */
const MAX_DAYS = 1_100;

/** `"09:30"` → 570 minutos; null si no es una hora válida. */
function minutesOf(time: string): number | null {
  const match = TIME.exec(time);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** Un horario es válido si cada tramo tiene inicio < fin y hay al menos un día abierto. */
export function isWorkingSchedule(value: unknown): value is WorkingSchedule {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return false;
  return entries.every(([day, range]) => {
    if (!(WEEKDAYS as readonly string[]).includes(day)) return false;
    if (!Array.isArray(range) || range.length !== 2) return false;
    const [from, to] = range as unknown[];
    if (typeof from !== 'string' || typeof to !== 'string') return false;
    const start = minutesOf(from);
    const end = minutesOf(to);
    return start !== null && end !== null && start < end;
  });
}

/** Día calendario de Lima de un instante, como `Date.UTC` de esa fecha a medianoche. */
function limaDay(instant: number): number {
  const lima = new Date(instant - LIMA_OFFSET_MS);
  return Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate());
}

/** El tramo abierto (ms epoch) del día de Lima `day`, o null si ese día no se atiende. */
function windowOf(
  day: number,
  schedule: WorkingSchedule,
  holidays: ReadonlySet<IsoDate>,
): { readonly start: number; readonly end: number } | null {
  const date = new Date(day);
  if (holidays.has(date.toISOString().slice(0, 10))) return null;
  const range = schedule[WEEKDAYS[date.getUTCDay()]!];
  if (range === undefined) return null;
  const start = minutesOf(range[0])!;
  const end = minutesOf(range[1])!;
  const midnight = day + LIMA_OFFSET_MS;
  return { start: midnight + start * MINUTE_MS, end: midnight + end * MINUTE_MS };
}

/**
 * Suma `minutes` minutos de atención a `start`. Si `start` cae fuera del horario, se empieza a
 * contar en la siguiente apertura (con 0 minutos devuelve esa apertura, o `start` si está
 * dentro del horario).
 */
export function addWorkingMinutes(
  start: Date,
  minutes: number,
  schedule: WorkingSchedule,
  holidays: ReadonlySet<IsoDate>,
): Date {
  if (!Number.isInteger(minutes) || minutes < 0) throw new RangeError('minutes debe ser un entero ≥ 0');
  if (!isWorkingSchedule(schedule)) throw new RangeError('Horario de atención inválido');
  let cursor = start.getTime();
  let remaining = minutes * MINUTE_MS;
  let day = limaDay(cursor);
  for (let i = 0; i < MAX_DAYS; i++, day += DAY_MS) {
    const window = windowOf(day, schedule, holidays);
    if (window === null || cursor >= window.end) continue;
    const from = Math.max(cursor, window.start);
    const available = window.end - from;
    if (remaining <= available) return new Date(from + remaining);
    remaining -= available;
    cursor = window.end;
  }
  throw new RangeError('El horario de atención no tiene tramos abiertos');
}

/** Minutos de atención completos entre `from` y `to` (0 si `to` ≤ `from`). */
export function workingMinutesBetween(
  from: Date,
  to: Date,
  schedule: WorkingSchedule,
  holidays: ReadonlySet<IsoDate>,
): number {
  if (!isWorkingSchedule(schedule)) throw new RangeError('Horario de atención inválido');
  const startMs = from.getTime();
  const endMs = to.getTime();
  if (endMs <= startMs) return 0;
  let total = 0;
  for (let day = limaDay(startMs); day <= limaDay(endMs); day += DAY_MS) {
    const window = windowOf(day, schedule, holidays);
    if (window === null) continue;
    const a = Math.max(startMs, window.start);
    const b = Math.min(endMs, window.end);
    if (b > a) total += b - a;
  }
  return Math.floor(total / MINUTE_MS);
}

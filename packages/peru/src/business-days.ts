/**
 * Días hábiles en Perú: excluye sábados, domingos y feriados (tabla `holidays`).
 * Las fechas se tratan como fechas calendario (YYYY-MM-DD), sin hora ni zona horaria.
 * Uso: plazo de 15 días hábiles del Libro de Reclamaciones, 8 días de la factura
 * negociable, fechas estimadas de entrega.
 */
export type IsoDate = string;

export function isBusinessDay(date: IsoDate, holidays: ReadonlySet<IsoDate>): boolean {
  const day = parseIsoDate(date).getUTCDay();
  return day !== 0 && day !== 6 && !holidays.has(date);
}

/** Suma `days` días hábiles a `start` (el día de inicio no cuenta). */
export function addBusinessDays(start: IsoDate, days: number, holidays: ReadonlySet<IsoDate>): IsoDate {
  if (!Number.isInteger(days) || days < 0) throw new RangeError('days debe ser un entero ≥ 0');
  let current = parseIsoDate(start);
  let remaining = days;
  while (remaining > 0) {
    current = new Date(current.getTime() + 86_400_000);
    if (isBusinessDay(formatIsoDate(current), holidays)) remaining--;
  }
  return formatIsoDate(current);
}

/** Fecha calendario en America/Lima (UTC−5, sin horario de verano) para un instante dado. */
export function limaDate(instant: Date): IsoDate {
  return formatIsoDate(new Date(instant.getTime() - 5 * 3_600_000));
}

function parseIsoDate(date: IsoDate): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError(`Fecha inválida: ${date}`);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || formatIsoDate(parsed) !== date)
    throw new RangeError(`Fecha inválida: ${date}`);
  return parsed;
}

function formatIsoDate(date: Date): IsoDate {
  return date.toISOString().slice(0, 10);
}

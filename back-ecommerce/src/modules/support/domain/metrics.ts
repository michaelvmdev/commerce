import { type IsoDate, workingMinutesBetween, type WorkingSchedule } from '@commerce/peru';

import { type TicketCategory, type TicketChannel } from './ticket';

/** Métricas del mes de soporte (doc 21 §6). */
export interface MetricTicket {
  readonly createdAt: Date;
  readonly channel: TicketChannel;
  readonly category: TicketCategory;
  readonly schedule: WorkingSchedule;
  readonly firstResponseDueAt: Date;
  readonly firstRespondedAt: Date | null;
  readonly resolutionDueAt: Date;
  readonly solvedAt: Date | null;
}

export interface SupportMetrics {
  readonly created: number;
  readonly solved: number;
  readonly firstResponded: number;
  /** % con primera respuesta a tiempo (null sin respuestas en el periodo). */
  readonly firstResponseOnTimePercent: number | null;
  readonly resolutionOnTimePercent: number | null;
  /** Mediana de minutos hábiles hasta la primera respuesta. */
  readonly medianFirstResponseMinutes: number | null;
  readonly byCategory: Readonly<Record<string, number>>;
  readonly byChannel: Readonly<Record<string, number>>;
}

const percent = (part: number, total: number): number | null =>
  total === 0 ? null : Math.round((part / total) * 1000) / 10;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

export function supportMetrics(
  rows: {
    readonly created: readonly MetricTicket[];
    readonly firstResponded: readonly MetricTicket[];
    readonly solved: readonly MetricTicket[];
  },
  holidays: ReadonlySet<IsoDate>,
): SupportMetrics {
  const count = (key: 'category' | 'channel') =>
    rows.created.reduce<Record<string, number>>((acc, row) => {
      acc[row[key]] = (acc[row[key]] ?? 0) + 1;
      return acc;
    }, {});
  const onTimeFirst = rows.firstResponded.filter(
    (row) =>
      row.firstRespondedAt !== null && row.firstRespondedAt.getTime() <= row.firstResponseDueAt.getTime(),
  ).length;
  const onTimeResolution = rows.solved.filter(
    (row) => row.solvedAt !== null && row.solvedAt.getTime() <= row.resolutionDueAt.getTime(),
  ).length;
  const minutes = rows.firstResponded
    .filter((row) => row.firstRespondedAt !== null)
    .map((row) => workingMinutesBetween(row.createdAt, row.firstRespondedAt!, row.schedule, holidays));
  return {
    created: rows.created.length,
    solved: rows.solved.length,
    firstResponded: rows.firstResponded.length,
    firstResponseOnTimePercent: percent(onTimeFirst, rows.firstResponded.length),
    resolutionOnTimePercent: percent(onTimeResolution, rows.solved.length),
    medianFirstResponseMinutes: median(minutes),
    byCategory: count('category'),
    byChannel: count('channel'),
  };
}

/** Inicio (UTC) del mes de Lima `2027-01` y del siguiente; null si no es un mes válido. */
export function limaMonthRange(month: string): { from: Date; to: Date } | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (match === null) return null;
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  // Lima está en UTC−5 todo el año.
  return {
    from: new Date(Date.UTC(year, index, 1, 5)),
    to: new Date(Date.UTC(year, index + 1, 1, 5)),
  };
}

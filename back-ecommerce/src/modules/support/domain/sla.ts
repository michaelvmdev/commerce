import { type SupportPriority, type SupportSlaTargets } from '@commerce/contracts';
import { addWorkingMinutes, type IsoDate, type WorkingSchedule, workingMinutesBetween } from '@commerce/peru';

/**
 * SLA de los tickets (doc 21 §5): primera respuesta y resolución en minutos hábiles de Lima, con el
 * horario y los plazos vigentes al crear el ticket (política con vigencia del ERP).
 */
export interface SlaPolicy {
  readonly schedule: WorkingSchedule;
  readonly targets: SupportSlaTargets;
}

/** Lunes a viernes de 09:00 a 18:00 y sábado de 09:00 a 13:00 (mientras el ERP no envíe otro). */
export const DEFAULT_BUSINESS_HOURS: WorkingSchedule = {
  mon: ['09:00', '18:00'],
  tue: ['09:00', '18:00'],
  wed: ['09:00', '18:00'],
  thu: ['09:00', '18:00'],
  fri: ['09:00', '18:00'],
  sat: ['09:00', '13:00'],
};

export const DEFAULT_SLA_TARGETS: SupportSlaTargets = {
  low: { firstResponseMinutes: 960, resolutionMinutes: 2700 },
  normal: { firstResponseMinutes: 480, resolutionMinutes: 1620 },
  high: { firstResponseMinutes: 240, resolutionMinutes: 960 },
  urgent: { firstResponseMinutes: 120, resolutionMinutes: 480 },
};

export const DEFAULT_SLA_POLICY: SlaPolicy = {
  schedule: DEFAULT_BUSINESS_HOURS,
  targets: DEFAULT_SLA_TARGETS,
};

/** Un plazo vence «pronto» si faltan 60 minutos o menos. */
export const DUE_SOON_MS = 60 * 60_000;

export interface SlaDueDates {
  readonly firstResponseDueAt: Date;
  readonly resolutionDueAt: Date;
}

/**
 * Plazos desde la creación. La resolución se corre los minutos hábiles que el ticket estuvo
 * esperando al cliente (`pausedMinutes`).
 */
export function slaDueDates(
  createdAt: Date,
  priority: SupportPriority,
  policy: SlaPolicy,
  pausedMinutes: number,
  holidays: ReadonlySet<IsoDate>,
): SlaDueDates {
  const target = policy.targets[priority];
  return {
    firstResponseDueAt: addWorkingMinutes(createdAt, target.firstResponseMinutes, policy.schedule, holidays),
    resolutionDueAt: addWorkingMinutes(
      createdAt,
      target.resolutionMinutes + pausedMinutes,
      policy.schedule,
      holidays,
    ),
  };
}

export function pausedWorkingMinutes(
  from: Date,
  to: Date,
  policy: SlaPolicy,
  holidays: ReadonlySet<IsoDate>,
): number {
  return workingMinutesBetween(from, to, policy.schedule, holidays);
}

export type SlaState = 'on_time' | 'due_soon' | 'overdue' | 'met' | 'missed' | 'paused';

/** Semáforo de un plazo: cumplido (a tiempo o tarde), en pausa o según lo que falta. */
export function slaState(dueAt: Date, metAt: Date | null, now: Date, paused = false): SlaState {
  if (metAt !== null) return metAt.getTime() <= dueAt.getTime() ? 'met' : 'missed';
  if (paused) return 'paused';
  const left = dueAt.getTime() - now.getTime();
  if (left < 0) return 'overdue';
  return left <= DUE_SOON_MS ? 'due_soon' : 'on_time';
}

/** Primer y último día de Lima que pueden hacer falta para calcular plazos desde `from`. */
export const HOLIDAY_LOOKAHEAD_DAYS = 400;

/**
 * Plazos del SLA de los tickets de soporte (doc 21 §5): la política `support_sla_targets` del
 * ERP, copiada a la tienda con `SettingsChanged`. Minutos **hábiles** (horario
 * `support_business_hours`) por prioridad, para la primera respuesta y la resolución. Ambos
 * sistemas validan con esta función: el ERP al guardar la versión y la tienda al copiarla.
 */
export const SUPPORT_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type SupportPriority = (typeof SUPPORT_PRIORITIES)[number];

export interface SupportSlaTarget {
  readonly firstResponseMinutes: number;
  readonly resolutionMinutes: number;
}

export type SupportSlaTargets = Readonly<Record<SupportPriority, SupportSlaTarget>>;

/** Hasta 30 días hábiles de 24 h: más es un error de tipeo. */
const MAX_MINUTES = 43_200;

const isMinutes = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_MINUTES;

/**
 * Las cuatro prioridades, sin claves de más; primera respuesta ≤ resolución; y una prioridad
 * más alta nunca tiene plazos más largos que una más baja.
 */
export function isSupportSlaTargets(value: unknown): value is SupportSlaTargets {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== SUPPORT_PRIORITIES.length) return false;
  let previous: SupportSlaTarget | null = null;
  for (const priority of SUPPORT_PRIORITIES) {
    const target = record[priority];
    if (target === null || typeof target !== 'object' || Array.isArray(target)) return false;
    const fields = target as Record<string, unknown>;
    if (Object.keys(fields).length !== 2) return false;
    const { firstResponseMinutes, resolutionMinutes } = fields;
    if (!isMinutes(firstResponseMinutes) || !isMinutes(resolutionMinutes)) return false;
    if (firstResponseMinutes > resolutionMinutes) return false;
    if (
      previous !== null &&
      (firstResponseMinutes > previous.firstResponseMinutes || resolutionMinutes > previous.resolutionMinutes)
    ) {
      return false;
    }
    previous = { firstResponseMinutes, resolutionMinutes };
  }
  return true;
}

import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { isSupportSlaTargets } from '@commerce/contracts';
import { type IsoDate, isWorkingSchedule } from '@commerce/peru';

export type SettingKind = 'tax_parameter' | 'business_policy';

/**
 * Parámetro con vigencia (doc 17 §3.6): tax_parameters (IGV, UIT, umbrales…) y
 * business_policies (días de devolución, tolerancias…). Nunca constantes en el código.
 */
export interface Setting {
  readonly kind: SettingKind;
  readonly key: string;
  /** Valor numérico exacto como texto decimal (p. ej. "0.18"), o null si es JSON. */
  readonly decimalValue: string | null;
  readonly jsonValue: unknown;
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate | null;
  readonly notes: string | null;
}

export function isEffectiveOn(setting: Setting, date: IsoDate): boolean {
  return setting.validFrom <= date && (setting.validTo === null || setting.validTo >= date);
}

/**
 * Para cada clave, la versión vigente en `date`: entre las que cubren la fecha gana
 * la de `validFrom` más reciente (permite programar cambios a futuro sin cortar la actual).
 */
export function selectEffective(settings: readonly Setting[], date: IsoDate): Setting[] {
  const byKey = new Map<string, Setting>();
  for (const setting of settings) {
    if (!isEffectiveOn(setting, date)) continue;
    const id = `${setting.kind}:${setting.key}`;
    const current = byKey.get(id);
    if (current === undefined || setting.validFrom > current.validFrom) byKey.set(id, setting);
  }
  return [...byKey.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key));
}

/** Valor "natural" para exponer: número exacto como texto, o el JSON tal cual. */
export function valueOf(setting: Setting): unknown {
  return setting.decimalValue ?? setting.jsonValue;
}

// ─── Nuevas versiones (doc 17 §3.6: todo cambio con motivo y auditado) ─────────

export interface NewSettingVersion {
  readonly kind: SettingKind;
  readonly key: string;
  readonly value: unknown;
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate | null;
  readonly notes: string;
}

const KEY_PATTERN = /^[a-z][a-z0-9_.]{1,59}$/;
const DECIMAL_PATTERN = /^\d{1,14}(\.\d{1,6})?$/;

const invalid = (code: string, message: string) => err(DomainError.validation(`settings.${code}`, message));

/** Decimal exacto como texto sin ceros sobrantes ("0.180" → "0.18"), o null si no es un decimal ≥ 0. */
function asDecimal(value: unknown): string | null {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string' || !DECIMAL_PATTERN.test(text)) return null;
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

const isInteger = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/**
 * Reglas de las claves que usa la tienda (se copian con `SettingsChanged`): tipo y rango.
 * El resto de claves solo exige un valor del tipo de su tabla.
 */
const KNOWN_KEYS: Record<string, { kind: SettingKind; valid: (s: Setting) => boolean; hint: string }> = {
  igv_rate: {
    kind: 'tax_parameter',
    valid: (s) => s.decimalValue !== null && Number(s.decimalValue) > 0 && Number(s.decimalValue) < 1,
    hint: 'una tasa decimal entre 0 y 1 (p. ej. 0.18)',
  },
  return_window_days: {
    kind: 'business_policy',
    valid: (s) => isInteger(s.jsonValue, 1, 365),
    hint: 'un número entero de días entre 1 y 365',
  },
  pending_payment_expiry_minutes: {
    kind: 'business_policy',
    valid: (s) => isInteger(s.jsonValue, 5, 1440),
    hint: 'un número entero de minutos entre 5 y 1 440',
  },
  // Caja de la tienda física (doc 19).
  pos_max_discount_percent: {
    kind: 'business_policy',
    valid: (s) =>
      typeof s.jsonValue === 'number' &&
      s.jsonValue >= 0 &&
      s.jsonValue <= 100 &&
      Math.abs(s.jsonValue * 100 - Math.round(s.jsonValue * 100)) < 1e-9,
    hint: 'un porcentaje entre 0 y 100 con hasta 2 decimales',
  },
  pos_cash_difference_tolerance_cents: {
    kind: 'business_policy',
    valid: (s) => isInteger(s.jsonValue, 0, 100_000),
    hint: 'un número entero de céntimos entre 0 y 100 000',
  },
  // Tickets de soporte de la tienda (doc 21 §5).
  support_business_hours: {
    kind: 'business_policy',
    valid: (s) => isWorkingSchedule(s.jsonValue),
    hint: 'un horario {"mon": ["09:00", "18:00"], …} con al menos un día y cada tramo con inicio antes del fin',
  },
  support_sla_targets: {
    kind: 'business_policy',
    valid: (s) => isSupportSlaTargets(s.jsonValue),
    hint: 'los minutos hábiles {firstResponseMinutes, resolutionMinutes} de low, normal, high y urgent, sin plazos más largos en una prioridad más alta',
  },
};

/**
 * Valida una nueva versión de un parámetro. Nunca rige antes de hoy (fecha de Lima): los cambios
 * se programan, no se aplican hacia atrás, porque ya hay comprobantes y pedidos calculados con
 * el valor anterior. Las versiones no se editan: un cambio es una versión nueva, y la vigente en
 * una fecha es la de `validFrom` más reciente (`selectEffective`).
 */
export function prepareSettingVersion(
  input: NewSettingVersion,
  today: IsoDate,
): Result<Setting, DomainError> {
  const key = input.key.trim();
  if (!KEY_PATTERN.test(key)) {
    return invalid('invalid_key', 'La clave va en minúsculas, con letras, números, «_» o «.» (2 a 60)');
  }
  if (input.validFrom < today) {
    return invalid(
      'retroactive_change',
      `Un parámetro no puede regir antes de hoy (${today}): programa el cambio`,
    );
  }
  if (input.validTo !== null && input.validTo < input.validFrom) {
    return invalid('invalid_validity', 'El fin de la vigencia no puede ser anterior a su inicio');
  }
  const notes = input.notes.trim();
  if (notes.length < 3 || notes.length > 500) {
    return invalid('reason_required', 'Indica el motivo del cambio (de 3 a 500 caracteres)');
  }

  let decimalValue: string | null = null;
  let jsonValue: unknown = null;
  if (input.kind === 'tax_parameter') {
    decimalValue = asDecimal(input.value);
    if (decimalValue === null) {
      if (input.value === null || typeof input.value !== 'object') {
        return invalid('invalid_value', 'Un parámetro tributario es un número ≥ 0 o un objeto JSON');
      }
      jsonValue = input.value;
    }
  } else {
    if (input.value === null || input.value === undefined) {
      return invalid('invalid_value', 'La política necesita un valor');
    }
    jsonValue = input.value;
  }

  const setting: Setting = {
    kind: input.kind,
    key,
    decimalValue,
    jsonValue,
    validFrom: input.validFrom,
    validTo: input.validTo,
    notes,
  };
  const known = KNOWN_KEYS[key];
  if (known !== undefined && known.kind !== input.kind) {
    return invalid(
      'wrong_kind',
      `«${key}» es un ${known.kind === 'tax_parameter' ? 'parámetro tributario' : 'política de negocio'}`,
    );
  }
  if (known !== undefined && !known.valid(setting)) {
    return invalid('invalid_value', `«${key}» debe ser ${known.hint}`);
  }
  return ok(setting);
}

export interface SettingChange {
  readonly kind: SettingKind;
  readonly key: string;
  readonly value: unknown;
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate | null;
}

/**
 * Foto que se envía a la tienda (`SettingsChanged`): por cada clave pedida, todas sus versiones
 * vigentes o futuras (`validTo` nulo o desde hoy), en orden de inicio. Las claves sin ninguna
 * versión vigente o futura no se envían (la tienda conserva lo que tenga).
 */
export function settingsSnapshot(
  settings: readonly Setting[],
  keys: readonly string[],
  today: IsoDate,
): SettingChange[] {
  return settings
    .filter((s) => keys.includes(s.key) && (s.validTo === null || s.validTo >= today))
    .sort((a, b) => a.key.localeCompare(b.key) || a.validFrom.localeCompare(b.validFrom))
    .map((s) => ({
      kind: s.kind,
      key: s.key,
      value: valueOf(s),
      validFrom: s.validFrom,
      validTo: s.validTo,
    }));
}

import { type IsoDate } from '@commerce/peru';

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

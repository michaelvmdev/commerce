import { type EcommerceSettingKey, isEcommerceSettingKey, isSupportSlaTargets } from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { isWorkingSchedule, Ruc } from '@commerce/peru';

/**
 * Copia local de la configuración del ERP (doc 17 §3.6): parámetros con vigencia y datos de la
 * empresa. El ERP valida al guardar; aquí se vuelve a validar porque un valor roto rompería el
 * checkout (IGV) o los plazos.
 */
export interface SyncedVersion {
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly value: unknown;
}

export interface IncomingChange extends SyncedVersion {
  readonly key: string;
}

const invalid = (message: string) => err(DomainError.validation('settings.invalid_synced_value', message));

const isInteger = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const VALID: Record<EcommerceSettingKey, (value: unknown) => boolean> = {
  igv_rate: (value) => {
    const rate = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : value;
    return typeof rate === 'number' && rate > 0 && rate < 1;
  },
  return_window_days: (value) => isInteger(value, 1, 365),
  pending_payment_expiry_minutes: (value) => isInteger(value, 5, 1440),
  support_business_hours: isWorkingSchedule,
  support_sla_targets: isSupportSlaTargets,
};

/**
 * Agrupa por clave las versiones que trae `SettingsChanged`. Las claves que la tienda no usa se
 * ignoran; un valor inválido, una vigencia invertida o dos versiones con el mismo inicio
 * rechazan el evento entero (el ERP lo estaciona para revisarlo).
 */
export function groupSyncedChanges(
  changes: readonly IncomingChange[],
): Result<Map<EcommerceSettingKey, SyncedVersion[]>, DomainError> {
  const byKey = new Map<EcommerceSettingKey, SyncedVersion[]>();
  for (const change of changes) {
    if (!isEcommerceSettingKey(change.key)) continue;
    if (!VALID[change.key](change.value)) return invalid(`Valor inválido para ${change.key}`);
    if (change.validTo !== null && change.validTo < change.validFrom) {
      return invalid(`Vigencia invertida en ${change.key}`);
    }
    const versions = byKey.get(change.key) ?? [];
    if (versions.some((v) => v.validFrom === change.validFrom)) {
      return invalid(`${change.key} trae dos versiones desde ${change.validFrom}`);
    }
    versions.push({ validFrom: change.validFrom, validTo: change.validTo, value: change.value });
    byKey.set(change.key, versions);
  }
  return ok(byKey);
}

export interface SyncedCompanyProfile {
  readonly ruc: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly fiscalAddress: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly website: string | null;
}

/** La empresa del ERP tiene que tener un RUC válido: es lo que la tienda muestra como proveedor. */
export function validSyncedCompany(profile: SyncedCompanyProfile): Result<SyncedCompanyProfile, DomainError> {
  const ruc = Ruc.create(profile.ruc);
  if (!ruc.ok) return invalid('RUC inválido en los datos de la empresa');
  return ok({ ...profile, ruc: ruc.value.value });
}

/** Combina el resultado de varias claves: alguna aplicada → aplicado; todas repetidas → repetido. */
export function combineOutcomes(
  outcomes: readonly ('applied' | 'duplicate' | 'stale')[],
): 'applied' | 'duplicate' | 'stale' {
  if (outcomes.includes('applied')) return 'applied';
  return outcomes.length > 0 && outcomes.every((o) => o === 'duplicate') ? 'duplicate' : 'stale';
}

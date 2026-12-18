import { Inject, Injectable } from '@nestjs/common';
import { type IntegrationEvent } from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';
import {
  combineOutcomes,
  groupSyncedChanges,
  type SyncedCompanyProfile,
  type SyncedVersion,
  validSyncedCompany,
} from '../domain/synced-settings';

export type SyncOutcome = 'applied' | 'duplicate' | 'stale';

/** Copia de la configuración del ERP (`synced_parameters` y la identidad legal de la tienda). */
export interface SyncedSettingsStore {
  /** Reemplaza todas las versiones de la clave si `sourceVersion` es más nueva que la guardada. */
  replaceVersions(
    key: string,
    versions: readonly SyncedVersion[],
    sourceVersion: number,
  ): Promise<SyncOutcome>;
  /** Guarda la foto de la empresa y la identidad legal de la tienda si `sourceVersion` es más nueva. */
  replaceCompany(profile: SyncedCompanyProfile, sourceVersion: number): Promise<SyncOutcome>;
}

export const SYNCED_SETTINGS_STORE = Symbol('SyncedSettingsStore');

/**
 * Consume del ERP `SettingsChanged` (IGV, plazo de devolución y de pago) y `CompanyProfileChanged`
 * (razón social, RUC y domicilio fiscal que la tienda muestra). Idempotente por versión: la foto
 * de `SettingsChanged` se ordena por `occurredAt` y la de la empresa por su `version`.
 */
@Injectable()
export class SettingsSyncEvents implements ErpEventHandler {
  readonly eventTypes = ['SettingsChanged', 'CompanyProfileChanged'] as const;

  constructor(@Inject(SYNCED_SETTINGS_STORE) private readonly store: SyncedSettingsStore) {}

  async handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>> {
    switch (event.eventType) {
      case 'SettingsChanged': {
        const grouped = groupSyncedChanges(event.payload.changes);
        if (!grouped.ok) return grouped;
        if (grouped.value.size === 0) return ok('stale');
        const version = Date.parse(event.occurredAt);
        const outcomes: SyncOutcome[] = [];
        for (const [key, versions] of grouped.value) {
          outcomes.push(await this.store.replaceVersions(key, versions, version));
        }
        return ok(combineOutcomes(outcomes));
      }
      case 'CompanyProfileChanged': {
        const { version, ...profile } = event.payload;
        const valid = validSyncedCompany(profile);
        if (!valid.ok) return valid;
        return ok(await this.store.replaceCompany(valid.value, version));
      }
      default:
        return err(
          DomainError.businessRule(
            'integration.unsupported_event',
            `Configuración no procesa ${event.eventType}.`,
          ),
        );
    }
  }
}

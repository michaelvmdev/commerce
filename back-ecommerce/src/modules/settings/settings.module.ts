import { Module } from '@nestjs/common';
import { SettingsSyncEvents, SYNCED_SETTINGS_STORE } from './application/settings-sync';
import { PrismaSyncedSettingsStore } from './infrastructure/persistence/prisma-synced-settings';

/**
 * Copia de la configuración del ERP (doc 17 §3.6): parámetros con vigencia (`SettingsChanged`) y
 * datos de la empresa (`CompanyProfileChanged`). Los demás módulos los leen con el puerto global
 * `STORE_POLICIES` (plazos) y `TaxRates` (IGV).
 */
@Module({
  providers: [SettingsSyncEvents, { provide: SYNCED_SETTINGS_STORE, useClass: PrismaSyncedSettingsStore }],
  exports: [SettingsSyncEvents],
})
export class SettingsModule {}

import { type Setting, type SettingKind } from './setting';

/** Puerto de lectura de parámetros con vigencia. */
export interface SettingsRepository {
  /** Todas las versiones (vigentes, pasadas y futuras) de las claves pedidas, o de todas. */
  findAll(filter?: { kind?: SettingKind; key?: string }): Promise<Setting[]>;
}

export const SETTINGS_REPOSITORY = Symbol('SettingsRepository');

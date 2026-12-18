import { type Setting, type SettingKind } from './setting';

/** Evento de integración para el outbox (el repositorio lo guarda en la misma transacción). */
export interface OutboxMessage {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly occurredAt: Date;
}

/** Quién y cuándo, para `created_by_user_id` y `audit_logs`. */
export interface SettingsAudit {
  readonly actorId: string;
  readonly at: Date;
}

/** Puerto de parámetros con vigencia. */
export interface SettingsRepository {
  /** Todas las versiones (vigentes, pasadas y futuras) de las claves pedidas, o de todas. */
  findAll(filter?: { kind?: SettingKind; key?: string }): Promise<Setting[]>;
  /**
   * Guarda una versión nueva, su auditoría y los eventos en una transacción. Devuelve false si
   * ya existe una versión de esa clave con el mismo inicio.
   */
  addVersion(setting: Setting, audit: SettingsAudit, outbox: readonly OutboxMessage[]): Promise<boolean>;
  /** Solo escribe eventos (republicar la configuración a la tienda). */
  publish(outbox: readonly OutboxMessage[]): Promise<void>;
}

export const SETTINGS_REPOSITORY = Symbol('SettingsRepository');

import { type IdGenerator } from '@commerce/kernel';
import { type CompanyProfile } from '../domain/company';
import { type SettingChange } from '../domain/setting';
import { type OutboxMessage } from '../domain/settings.repository';

/** `SettingsChanged@1` con la foto de las claves que usa la tienda (doc 17 §3.6). */
export function settingsChangedMessage(
  changes: readonly SettingChange[],
  ids: IdGenerator,
  at: Date,
): OutboxMessage {
  return {
    eventId: ids.next(),
    eventType: 'SettingsChanged',
    eventVersion: 1,
    aggregateType: 'settings',
    aggregateId: 'ecommerce',
    payload: { changes },
    occurredAt: at,
  };
}

/** `CompanyProfileChanged@1`: la identidad legal que muestra la tienda. `version` = epoch ms. */
export function companyProfileChangedMessage(
  profile: CompanyProfile,
  ids: IdGenerator,
  at: Date,
): OutboxMessage {
  return {
    eventId: ids.next(),
    eventType: 'CompanyProfileChanged',
    eventVersion: 1,
    aggregateType: 'company',
    aggregateId: profile.ruc,
    payload: { ...profile, version: at.getTime() },
    occurredAt: at,
  };
}

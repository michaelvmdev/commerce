import {
  companyProfileChangedV1,
  createIntegrationEvent,
  settingsChangedV1,
  type IntegrationEvent,
} from '@commerce/contracts';
import { type SyncedCompanyProfile, type SyncedVersion } from '../domain/synced-settings';
import { SettingsSyncEvents, type SyncedSettingsStore, type SyncOutcome } from './settings-sync';

class FakeStore implements SyncedSettingsStore {
  readonly versions = new Map<string, { versions: readonly SyncedVersion[]; source: number }>();
  company: { profile: SyncedCompanyProfile; source: number } | null = null;

  private compare(stored: number | undefined, incoming: number): SyncOutcome {
    if (stored === undefined || stored < incoming) return 'applied';
    return stored === incoming ? 'duplicate' : 'stale';
  }

  async replaceVersions(
    key: string,
    versions: readonly SyncedVersion[],
    source: number,
  ): Promise<SyncOutcome> {
    const outcome = this.compare(this.versions.get(key)?.source, source);
    if (outcome === 'applied') this.versions.set(key, { versions, source });
    return outcome;
  }

  async replaceCompany(profile: SyncedCompanyProfile, source: number): Promise<SyncOutcome> {
    const outcome = this.compare(this.company?.source, source);
    if (outcome === 'applied') this.company = { profile, source };
    return outcome;
  }
}

const settingsEvent = (occurredAt: string, changes: { key: string; value: unknown; validFrom: string }[]) =>
  createIntegrationEvent(
    settingsChangedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-000000000001', occurredAt },
    {
      changes: changes.map((c) => ({
        kind: c.key === 'igv_rate' ? ('tax_parameter' as const) : ('business_policy' as const),
        key: c.key,
        value: c.value as never,
        validFrom: c.validFrom,
        validTo: null,
      })),
    },
  ) as IntegrationEvent;

const profile: SyncedCompanyProfile = {
  ruc: '20100070970',
  legalName: 'Comercio Perú S.A.C.',
  tradeName: null,
  fiscalAddress: 'Av. Larco 123',
  email: null,
  phone: null,
  website: null,
};
const companyEvent = (version: number, ruc = profile.ruc) =>
  createIntegrationEvent(
    companyProfileChangedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-000000000002', occurredAt: '2026-12-17T15:00:00Z' },
    { ...profile, ruc, version },
  ) as IntegrationEvent;

describe('SettingsSyncEvents', () => {
  it('reemplaza la foto de cada clave solo con eventos más nuevos', async () => {
    const store = new FakeStore();
    const events = new SettingsSyncEvents(store);
    const first = settingsEvent('2026-12-17T15:00:00Z', [
      { key: 'igv_rate', value: '0.18', validFrom: '2011-03-01' },
      { key: 'return_window_days', value: 15, validFrom: '2026-01-01' },
    ]);
    expect(await events.handle(first)).toEqual({ ok: true, value: 'applied' });
    expect(await events.handle(first)).toEqual({ ok: true, value: 'duplicate' });
    const older = settingsEvent('2026-12-17T14:00:00Z', [
      { key: 'return_window_days', value: 30, validFrom: '2026-01-01' },
    ]);
    expect(await events.handle(older)).toEqual({ ok: true, value: 'stale' });
    expect(store.versions.get('return_window_days')?.versions).toEqual([
      { validFrom: '2026-01-01', validTo: null, value: 15 },
    ]);
    // Solo claves que la tienda no usa: nada que hacer.
    expect(
      await events.handle(
        settingsEvent('2026-12-17T16:00:00Z', [{ key: 'uit', value: 5500, validFrom: '2026-01-01' }]),
      ),
    ).toEqual({ ok: true, value: 'stale' });
  });

  it('rechaza un valor inválido sin tocar la copia', async () => {
    const store = new FakeStore();
    const result = await new SettingsSyncEvents(store).handle(
      settingsEvent('2026-12-17T15:00:00Z', [{ key: 'igv_rate', value: '1.18', validFrom: '2027-01-01' }]),
    );
    expect(result.ok ? null : result.error.code).toBe('settings.invalid_synced_value');
    expect(store.versions.size).toBe(0);
  });

  it('guarda los datos de la empresa por versión y exige un RUC válido', async () => {
    const store = new FakeStore();
    const events = new SettingsSyncEvents(store);
    expect(await events.handle(companyEvent(2))).toEqual({ ok: true, value: 'applied' });
    expect(await events.handle(companyEvent(2))).toEqual({ ok: true, value: 'duplicate' });
    expect(await events.handle(companyEvent(1))).toEqual({ ok: true, value: 'stale' });
    expect(store.company).toEqual({ profile, source: 2 });
    const wrong = await events.handle(companyEvent(3, '20100070971'));
    expect(wrong.ok ? null : wrong.error.code).toBe('settings.invalid_synced_value');
  });

  it('no procesa otros eventos', async () => {
    const event = { eventType: 'OrderPaid' } as unknown as IntegrationEvent;
    const result = await new SettingsSyncEvents(new FakeStore()).handle(event);
    expect(result.ok ? null : result.error.code).toBe('integration.unsupported_event');
  });
});

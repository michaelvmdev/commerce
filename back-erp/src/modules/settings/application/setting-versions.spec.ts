import { FixedClock } from '@commerce/kernel';
import { type CompanyProfile, type CompanyRepository } from '../domain/company';
import { type Setting, type SettingKind } from '../domain/setting';
import {
  type OutboxMessage,
  type SettingsAudit,
  type SettingsRepository,
} from '../domain/settings.repository';
import {
  CreateSettingVersionCommand,
  CreateSettingVersionHandler,
  PublishEcommerceSettingsHandler,
} from './setting-versions';

const NOW = new Date('2026-12-17T15:00:00Z');

class FakeSettings implements SettingsRepository {
  audits: SettingsAudit[] = [];
  outbox: OutboxMessage[] = [];
  /** Simula una carrera: otra persona creó la misma versión entre la lectura y la escritura. */
  raceOnWrite = false;
  constructor(public settings: Setting[]) {}

  async findAll(filter: { kind?: SettingKind; key?: string } = {}): Promise<Setting[]> {
    return this.settings.filter((s) => (filter.kind ?? s.kind) === s.kind && (filter.key ?? s.key) === s.key);
  }

  async addVersion(
    setting: Setting,
    audit: SettingsAudit,
    outbox: readonly OutboxMessage[],
  ): Promise<boolean> {
    if (this.raceOnWrite) return false;
    this.settings.push(setting);
    this.audits.push(audit);
    this.outbox.push(...outbox);
    return true;
  }

  async publish(outbox: readonly OutboxMessage[]): Promise<void> {
    this.outbox.push(...outbox);
  }
}

class FakeCompanies implements CompanyRepository {
  constructor(public profile: CompanyProfile | null) {}
  async get(): Promise<CompanyProfile | null> {
    return this.profile;
  }
  async save(): Promise<void> {
    throw new Error('no se usa');
  }
}

const seed = (): Setting[] => [
  {
    kind: 'tax_parameter',
    key: 'igv_rate',
    decimalValue: '0.18',
    jsonValue: null,
    validFrom: '2011-03-01',
    validTo: null,
    notes: null,
  },
  {
    kind: 'tax_parameter',
    key: 'uit',
    decimalValue: '5500',
    jsonValue: null,
    validFrom: '2026-01-01',
    validTo: null,
    notes: null,
  },
  {
    kind: 'business_policy',
    key: 'return_window_days',
    decimalValue: null,
    jsonValue: 30,
    validFrom: '2026-01-01',
    validTo: null,
    notes: null,
  },
];

let counter = 0;
const ids = { next: () => `evt-${++counter}` };

describe('settings: versiones de parámetros', () => {
  beforeEach(() => (counter = 0));

  it('programa una versión de una clave de la tienda y publica la foto completa de esa clave', async () => {
    const settings = new FakeSettings(seed());
    const handler = new CreateSettingVersionHandler(settings, new FixedClock(NOW), ids);
    const result = await handler.execute(
      new CreateSettingVersionCommand(
        {
          kind: 'tax_parameter',
          key: 'igv_rate',
          value: '0.19',
          validFrom: '2027-01-01',
          validTo: null,
          notes: 'Ley nueva',
        },
        'user-1',
      ),
    );
    expect(result).toMatchObject({ ok: true, value: { decimalValue: '0.19', validFrom: '2027-01-01' } });
    expect(settings.audits).toEqual([{ actorId: 'user-1', at: NOW }]);
    expect(settings.outbox).toEqual([
      {
        eventId: 'evt-1',
        eventType: 'SettingsChanged',
        eventVersion: 1,
        aggregateType: 'settings',
        aggregateId: 'ecommerce',
        payload: {
          changes: [
            { kind: 'tax_parameter', key: 'igv_rate', value: '0.18', validFrom: '2011-03-01', validTo: null },
            { kind: 'tax_parameter', key: 'igv_rate', value: '0.19', validFrom: '2027-01-01', validTo: null },
          ],
        },
        occurredAt: NOW,
      },
    ]);
  });

  it('no publica claves que la tienda no usa', async () => {
    const settings = new FakeSettings(seed());
    const handler = new CreateSettingVersionHandler(settings, new FixedClock(NOW), ids);
    const result = await handler.execute(
      new CreateSettingVersionCommand(
        {
          kind: 'tax_parameter',
          key: 'uit',
          value: 5700,
          validFrom: '2027-01-01',
          validTo: null,
          notes: 'UIT 2027',
        },
        'user-1',
      ),
    );
    expect(result.ok).toBe(true);
    expect(settings.outbox).toEqual([]);
    expect(settings.audits).toHaveLength(1);
  });

  it('rechaza una versión inválida o que ya existe (también en carrera)', async () => {
    const settings = new FakeSettings(seed());
    const handler = new CreateSettingVersionHandler(settings, new FixedClock(NOW), ids);
    const command = (validFrom: string) =>
      new CreateSettingVersionCommand(
        {
          kind: 'business_policy',
          key: 'return_window_days',
          value: 15,
          validFrom,
          validTo: null,
          notes: 'Campaña',
        },
        'user-1',
      );
    const retro = await handler.execute(command('2026-01-01'));
    expect(retro.ok ? null : retro.error.code).toBe('settings.retroactive_change');

    unwrapOk(await handler.execute(command('2027-02-01')));
    const twice = await handler.execute(command('2027-02-01'));
    expect(twice.ok ? null : twice.error.code).toBe('settings.version_exists');

    settings.raceOnWrite = true;
    const race = await handler.execute(command('2027-03-01'));
    expect(race.ok ? null : race.error.code).toBe('settings.version_exists');
  });

  it('reenvía a la tienda sus parámetros y la empresa', async () => {
    const settings = new FakeSettings(seed());
    const company: CompanyProfile = {
      ruc: '20100070970',
      legalName: 'Comercio Perú S.A.C.',
      tradeName: null,
      fiscalAddress: 'Av. Larco 123',
      email: null,
      phone: null,
      website: null,
    };
    const result = await new PublishEcommerceSettingsHandler(
      settings,
      new FakeCompanies(company),
      new FixedClock(NOW),
      ids,
    ).execute();
    expect(result).toEqual({ keys: ['igv_rate', 'return_window_days'], company: true });
    expect(settings.outbox.map((m) => m.eventType)).toEqual(['SettingsChanged', 'CompanyProfileChanged']);
    expect(settings.outbox[1]!.payload).toEqual({ ...company, version: NOW.getTime() });
  });

  it('sin empresa ni claves no publica nada', async () => {
    const settings = new FakeSettings([]);
    const result = await new PublishEcommerceSettingsHandler(
      settings,
      new FakeCompanies(null),
      new FixedClock(NOW),
      ids,
    ).execute();
    expect(result).toEqual({ keys: [], company: false });
    expect(settings.outbox).toEqual([]);
  });
});

function unwrapOk<T>(result: { ok: true; value: T } | { ok: false }): T {
  if (!result.ok) throw new Error('se esperaba ok');
  return result.value;
}

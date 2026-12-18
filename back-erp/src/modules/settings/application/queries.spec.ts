import { FixedClock } from '@commerce/kernel';
import { type Setting, type SettingKind } from '../domain/setting';
import { type SettingsRepository } from '../domain/settings.repository';
import {
  GetEffectiveSettingHandler,
  GetEffectiveSettingQuery,
  GetEffectiveSettingsHandler,
  GetEffectiveSettingsQuery,
} from './queries';

class InMemorySettingsRepository implements SettingsRepository {
  constructor(private readonly settings: Setting[]) {}

  async findAll(filter: { kind?: SettingKind; key?: string } = {}): Promise<Setting[]> {
    return this.settings.filter(
      (s) =>
        (filter.kind === undefined || s.kind === filter.kind) &&
        (filter.key === undefined || s.key === filter.key),
    );
  }

  addVersion(): Promise<boolean> {
    return Promise.reject(new Error('solo lectura'));
  }

  publish(): Promise<void> {
    return Promise.reject(new Error('solo lectura'));
  }
}

const settings: Setting[] = [
  {
    kind: 'tax_parameter',
    key: 'uit',
    decimalValue: '5350',
    jsonValue: null,
    validFrom: '2025-01-01',
    validTo: '2025-12-31',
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

// 2026-12-11T03:00Z es todavía 10 de diciembre en Lima (UTC−5).
const clock = new FixedClock(new Date('2026-12-11T03:00:00Z'));
const repository = new InMemorySettingsRepository(settings);

describe('GetEffectiveSettingsHandler', () => {
  it('usa la fecha de Lima por defecto', async () => {
    const result = await new GetEffectiveSettingsHandler(repository, clock).execute(
      new GetEffectiveSettingsQuery(),
    );
    expect(result.date).toBe('2026-12-10');
    expect(result.settings.map((s) => s.key)).toEqual(['return_window_days', 'uit']);
  });

  it('respeta la fecha pedida', async () => {
    const result = await new GetEffectiveSettingsHandler(repository, clock).execute(
      new GetEffectiveSettingsQuery('2025-03-01'),
    );
    expect(result.settings).toHaveLength(1);
    expect(result.settings[0]?.decimalValue).toBe('5350');
  });
});

describe('GetEffectiveSettingHandler', () => {
  const handler = new GetEffectiveSettingHandler(repository, clock);

  it('devuelve el valor vigente de una clave', async () => {
    const result = await handler.execute(new GetEffectiveSettingQuery('tax_parameter', 'uit'));
    expect(result.ok && result.value.decimalValue).toBe('5500');
  });

  it('informa not_found cuando no hay valor vigente', async () => {
    const result = await handler.execute(new GetEffectiveSettingQuery('tax_parameter', 'uit', '2024-01-01'));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('not_found');
      expect(result.error.code).toBe('setting.not_effective');
    }
  });
});

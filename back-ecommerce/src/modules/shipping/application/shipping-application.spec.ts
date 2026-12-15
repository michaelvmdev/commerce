import { ConcurrencyConflictError, type IdGenerator } from '@commerce/kernel';

import { type HolidayCalendar } from '../../../shared/application/geography';
import {
  ShippingMethod,
  type ShippingMethodDefinition,
  type ShippingMethodProps,
} from '../domain/shipping-method';
import { ShippingZone, type ShippingZoneDefinition, type ShippingZoneProps } from '../domain/shipping-zone';
import {
  GetShippingZoneHandler,
  GetShippingZoneQuery,
  ListShippingMethodsHandler,
  ListShippingZonesHandler,
  SaveShippingMethodCommand,
  SaveShippingMethodHandler,
  SaveShippingZoneCommand,
  SaveShippingZoneHandler,
} from './commands';
import {
  type SaveOutcome,
  type ShippingMethodRepository,
  type ShippingQueries,
  type ShippingZoneRepository,
} from './ports';
import { ShippingQuoter } from './shipping-quoter';

const MONDAY_10AM = new Date('2026-12-14T15:00:00Z');

class InMemoryShipping implements ShippingMethodRepository, ShippingZoneRepository, ShippingQueries {
  readonly methodRows = new Map<string, ShippingMethodProps>();
  readonly zoneRows = new Map<string, ShippingZoneProps>();

  async findById(id: string): Promise<never> {
    throw new Error(`usar methodsRepo/zonesRepo (${id})`);
  }
  async save(): Promise<SaveOutcome> {
    throw new Error('usar methodsRepo/zonesRepo');
  }

  readonly methodsRepo: ShippingMethodRepository = {
    findById: async (id) => {
      const row = this.methodRows.get(id);
      return row === undefined ? null : ShippingMethod.restore(row);
    },
    save: async (method, expected) => this.store(this.methodRows, method.snapshot, expected),
  };

  readonly zonesRepo: ShippingZoneRepository = {
    findById: async (id) => {
      const row = this.zoneRows.get(id);
      return row === undefined ? null : ShippingZone.restore(row);
    },
    save: async (zone, expected) => this.store(this.zoneRows, zone.snapshot, expected),
  };

  private store<T extends { id: string; code: string; version: number }>(
    rows: Map<string, T>,
    row: T,
    expected: number | null,
  ): SaveOutcome {
    if ([...rows.values()].some((other) => other.code === row.code && other.id !== row.id))
      return 'code_taken';
    const current = rows.get(row.id);
    if (expected !== null && current?.version !== expected)
      throw new ConcurrencyConflictError('shipping', row.id);
    rows.set(row.id, { ...row, version: expected === null ? 0 : expected + 1 });
    return 'saved';
  }

  async methods() {
    return [...this.methodRows.values()].sort((a, b) => a.sortOrder - b.sortOrder);
  }
  async zones() {
    return [...this.zoneRows.values()].map((zone) => ({
      id: zone.id,
      code: zone.code,
      name: zone.name,
      priority: zone.priority,
      isActive: zone.isActive,
      prefixCount: zone.ubigeoPrefixes.length,
      rateCount: zone.rates.length,
      version: zone.version,
    }));
  }
  async activeZonesCovering(ubigeoCode: string) {
    return [...this.zoneRows.values()].filter(
      (zone) => zone.isActive && zone.ubigeoPrefixes.some((prefix) => ubigeoCode.startsWith(prefix)),
    );
  }
  async missingMethodIds(ids: readonly string[]) {
    return ids.filter((id) => !this.methodRows.has(id));
  }
}

class CountingIds implements IdGenerator {
  private n = 0;
  next() {
    this.n += 1;
    return `id-${this.n}`;
  }
}

const methodDef = (overrides: Partial<ShippingMethodDefinition> = {}): ShippingMethodDefinition => ({
  code: 'standard',
  name: 'Envío a domicilio',
  kind: 'home_delivery',
  description: null,
  cutoffTime: null,
  preparationDays: 1,
  carrierCode: null,
  sortOrder: 10,
  isActive: true,
  ...overrides,
});

const zoneDef = (
  methodId: string,
  overrides: Partial<ShippingZoneDefinition> = {},
): ShippingZoneDefinition => ({
  code: 'LIMA',
  name: 'Lima Metropolitana',
  description: null,
  priority: 0,
  isActive: true,
  ubigeoPrefixes: ['1501'],
  rates: [
    {
      methodId,
      type: 'flat',
      minWeightGrams: null,
      maxWeightGrams: null,
      minOrderCents: null,
      maxOrderCents: null,
      priceCents: 1200,
      extraPerKgCents: null,
      transitDaysMin: 1,
      transitDaysMax: 2,
      validFrom: null,
      validTo: null,
      isActive: true,
    },
  ],
  ...overrides,
});

function setup() {
  const store = new InMemoryShipping();
  const ids = new CountingIds();
  const asked: [string, string][] = [];
  const holidays: HolidayCalendar = {
    between: async (from, to) => {
      asked.push([from, to]);
      return new Set(['2026-12-15']);
    },
  };
  return {
    store,
    asked,
    saveMethod: new SaveShippingMethodHandler(store.methodsRepo, ids),
    saveZone: new SaveShippingZoneHandler(store.zonesRepo, store, ids),
    listMethods: new ListShippingMethodsHandler(store),
    listZones: new ListShippingZonesHandler(store),
    getZone: new GetShippingZoneHandler(store.zonesRepo),
    quoter: new ShippingQuoter(store, holidays),
  };
}

describe('backoffice de envíos', () => {
  it('crea y edita métodos con control de versión', async () => {
    const app = setup();
    const created = await app.saveMethod.execute(new SaveShippingMethodCommand(null, null, methodDef()));
    expect(created).toEqual({ ok: true, value: { id: 'id-1', version: 0 } });
    const taken = await app.saveMethod.execute(
      new SaveShippingMethodCommand(null, null, methodDef({ code: 'STANDARD' })),
    );
    expect(taken.ok ? null : taken.error.code).toBe('shipping.code_taken');
    const invalid = await app.saveMethod.execute(
      new SaveShippingMethodCommand(null, null, methodDef({ code: '' })),
    );
    expect(invalid.ok).toBe(false);

    const updated = await app.saveMethod.execute(
      new SaveShippingMethodCommand('id-1', 0, methodDef({ name: 'Domicilio', cutoffTime: '12:00' })),
    );
    expect(updated).toEqual({ ok: true, value: { id: 'id-1', version: 1 } });
    const stale = await app.saveMethod.execute(new SaveShippingMethodCommand('id-1', 0, methodDef()));
    expect(stale.ok ? null : stale.error).toMatchObject({
      code: 'shipping.version_mismatch',
      details: { currentVersion: 1 },
    });
    const locked = await app.saveMethod.execute(
      new SaveShippingMethodCommand('id-1', 1, methodDef({ kind: 'express' })),
    );
    expect(locked.ok ? null : locked.error.code).toBe('shipping.method_locked');
    const missing = await app.saveMethod.execute(new SaveShippingMethodCommand('nope', 0, methodDef()));
    expect(missing.ok ? null : missing.error.code).toBe('shipping.method_not_found');
    expect((await app.listMethods.execute()).map((m) => [m.name, m.cutoffTime, m.version])).toEqual([
      ['Domicilio', '12:00', 1],
    ]);
  });

  it('crea y edita zonas; sus tarifas deben usar métodos existentes', async () => {
    const app = setup();
    await app.saveMethod.execute(new SaveShippingMethodCommand(null, null, methodDef()));
    const unknown = await app.saveZone.execute(new SaveShippingZoneCommand(null, null, zoneDef('ghost')));
    expect(unknown.ok ? null : unknown.error).toMatchObject({
      code: 'shipping.method_not_found',
      details: { methodIds: ['ghost'] },
    });
    const created = await app.saveZone.execute(new SaveShippingZoneCommand(null, null, zoneDef('id-1')));
    expect(created).toEqual({ ok: true, value: { id: 'id-3', version: 0 } });
    const taken = await app.saveZone.execute(new SaveShippingZoneCommand(null, null, zoneDef('id-1')));
    expect(taken.ok ? null : taken.error.code).toBe('shipping.code_taken');
    expect(
      (
        await app.saveZone.execute(
          new SaveShippingZoneCommand(null, null, zoneDef('id-1', { ubigeoPrefixes: [] })),
        )
      ).ok,
    ).toBe(false);

    const updated = await app.saveZone.execute(
      new SaveShippingZoneCommand('id-3', 0, zoneDef('id-1', { ubigeoPrefixes: ['1501', '0701'] })),
    );
    expect(updated).toEqual({ ok: true, value: { id: 'id-3', version: 1 } });
    const stale = await app.saveZone.execute(new SaveShippingZoneCommand('id-3', 0, zoneDef('id-1')));
    expect(stale.ok ? null : stale.error.code).toBe('shipping.version_mismatch');
    expect(
      (await app.saveZone.execute(new SaveShippingZoneCommand('id-3', 1, zoneDef('id-1', { name: '' })))).ok,
    ).toBe(false);
    const missing = await app.saveZone.execute(new SaveShippingZoneCommand('nope', 0, zoneDef('id-1')));
    expect(missing.ok ? null : missing.error.code).toBe('shipping.zone_not_found');

    expect(await app.listZones.execute()).toEqual([
      {
        id: 'id-3',
        code: 'LIMA',
        name: 'Lima Metropolitana',
        priority: 0,
        isActive: true,
        prefixCount: 2,
        rateCount: 1,
        version: 1,
      },
    ]);
    const detail = await app.getZone.execute(new GetShippingZoneQuery('id-3'));
    expect(detail.ok && detail.value.ubigeoPrefixes).toEqual(['0701', '1501']);
    const none = await app.getZone.execute(new GetShippingZoneQuery('nope'));
    expect(none.ok ? null : none.error.code).toBe('shipping.zone_not_found');
  });
});

describe('cotizador', () => {
  it('cotiza con las zonas que cubren el distrito y salta los feriados', async () => {
    const app = setup();
    await app.saveMethod.execute(new SaveShippingMethodCommand(null, null, methodDef()));
    await app.saveZone.execute(new SaveShippingZoneCommand(null, null, zoneDef('id-1')));
    const parcel = { weightGrams: null, merchandiseCents: 5000 };
    const quote = await app.quoter.quote({ ubigeoCode: '150122', parcel, now: MONDAY_10AM });
    // Martes 15 feriado: despacha el miércoles; llega jue–vie.
    expect(quote).toEqual({
      zone: { id: 'id-2', code: 'LIMA', name: 'Lima Metropolitana' },
      options: [
        expect.objectContaining({
          methodCode: 'standard',
          priceCents: 1200,
          delivery: { from: '2026-12-17', to: '2026-12-18' },
        }),
      ],
    });
    expect(app.asked).toEqual([['2026-12-14', '2027-05-31']]);
    expect(await app.quoter.quote({ ubigeoCode: '040101', parcel, now: MONDAY_10AM })).toEqual({
      zone: null,
      options: [],
    });
    expect(app.asked).toHaveLength(1);
  });
});

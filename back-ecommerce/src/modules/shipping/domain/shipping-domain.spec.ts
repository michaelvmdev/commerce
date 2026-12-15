import { ShippingMethod, type ShippingMethodDefinition, type ShippingMethodProps } from './shipping-method';
import { deliveryWindow, quoteShipping, ratePrice, resolveZone, type Parcel } from './shipping-quote';
import {
  isUbigeoPrefix,
  type ShippingRate,
  ShippingZone,
  type ShippingZoneDefinition,
  type ShippingZoneProps,
} from './shipping-zone';

// Lunes 14/12/2026, 10:00 en Lima (15:00 UTC). Feriado: martes 08/12 (Inmaculada Concepción).
const MONDAY_10AM = new Date('2026-12-14T15:00:00Z');
const NO_HOLIDAYS: ReadonlySet<string> = new Set();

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

const rate = (overrides: Partial<ShippingRate> = {}): ShippingRate => ({
  methodId: 'm-standard',
  type: 'flat',
  minWeightGrams: null,
  maxWeightGrams: null,
  minOrderCents: null,
  maxOrderCents: null,
  priceCents: 1000,
  extraPerKgCents: null,
  transitDaysMin: 1,
  transitDaysMax: 2,
  validFrom: null,
  validTo: null,
  isActive: true,
  ...overrides,
});

const zoneDef = (overrides: Partial<ShippingZoneDefinition> = {}): ShippingZoneDefinition => ({
  code: 'lima-a',
  name: 'Lima Metropolitana A',
  description: null,
  priority: 0,
  isActive: true,
  ubigeoPrefixes: ['150122', '150131'],
  rates: [rate()],
  ...overrides,
});

const zone = (id: string, overrides: Partial<ShippingZoneDefinition> = {}): ShippingZoneProps => {
  const created = ShippingZone.create(id, zoneDef(overrides));
  if (!created.ok) throw created.error;
  return created.value.snapshot;
};

const method = (id: string, overrides: Partial<ShippingMethodDefinition> = {}): ShippingMethodProps => {
  const created = ShippingMethod.create(id, methodDef(overrides));
  if (!created.ok) throw created.error;
  return created.value.snapshot;
};

const parcel = (overrides: Partial<Parcel> = {}): Parcel => ({
  weightGrams: 1500,
  merchandiseCents: 12000,
  ...overrides,
});

describe('ShippingMethod', () => {
  it('normaliza el código y deduce si lleva dirección', () => {
    expect(method('m1', { code: ' Standard ', description: '  ' })).toMatchObject({
      code: 'standard',
      description: null,
      requiresAddress: true,
      version: 0,
    });
    expect(method('m2', { code: 'tienda', kind: 'store_pickup' }).requiresAddress).toBe(false);
  });

  it.each<[Partial<ShippingMethodDefinition>, string]>([
    [{ code: 'x' }, 'shipping.invalid_code'],
    [{ name: ' ' }, 'shipping.invalid_name'],
    [{ description: 'x'.repeat(501) }, 'shipping.invalid_description'],
    [{ kind: 'drone' as never }, 'shipping.invalid_kind'],
    [{ cutoffTime: '25:00' }, 'shipping.invalid_cutoff'],
    [{ preparationDays: 31 }, 'shipping.invalid_preparation'],
    [{ preparationDays: 1.5 }, 'shipping.invalid_preparation'],
    [{ carrierCode: 'x'.repeat(41) }, 'shipping.invalid_carrier'],
    [{ sortOrder: 20_000 }, 'shipping.invalid_sort_order'],
  ])('rechaza %o', (overrides: Partial<ShippingMethodDefinition>, code: string) => {
    const result = ShippingMethod.create('m1', methodDef(overrides));
    expect(result.ok ? null : result.error.code).toBe(code);
  });

  it('edita todo salvo el código y el tipo', () => {
    const m = ShippingMethod.restore(method('m1'));
    expect(m.update(methodDef({ name: 'Domicilio', cutoffTime: '12:00', isActive: false })).ok).toBe(true);
    expect(m.snapshot).toMatchObject({ name: 'Domicilio', cutoffTime: '12:00', isActive: false });
    const locked = m.update(methodDef({ code: 'other' }));
    expect(locked.ok ? null : locked.error.code).toBe('shipping.method_locked');
    expect(m.update(methodDef({ kind: 'express' })).ok).toBe(false);
    expect(m.update(methodDef({ name: '' })).ok).toBe(false);
    expect(m.version).toBe(0);
  });
});

describe('ShippingZone', () => {
  it.each([
    ['15', true],
    ['1501', true],
    ['150122', true],
    ['25', true],
    ['26', false],
    ['00', false],
    ['1500', false],
    ['150100', false],
    ['150', false],
    ['15a1', false],
  ])('prefijo %s válido: %s', (prefix: string, expected: boolean) => {
    expect(isUbigeoPrefix(prefix)).toBe(expected);
  });

  it('normaliza el código y ordena y depura los prefijos', () => {
    expect(zone('z1', { ubigeoPrefixes: [' 150131', '150122', '150122'] })).toMatchObject({
      code: 'LIMA-A',
      ubigeoPrefixes: ['150122', '150131'],
      version: 0,
    });
  });

  it.each<[Partial<ShippingZoneDefinition>, string]>([
    [{ code: '-' }, 'shipping.invalid_code'],
    [{ name: '' }, 'shipping.invalid_name'],
    [{ description: 'x'.repeat(501) }, 'shipping.invalid_description'],
    [{ priority: 2000 }, 'shipping.invalid_priority'],
    [{ ubigeoPrefixes: [] }, 'shipping.invalid_prefixes'],
    [{ ubigeoPrefixes: ['15', '99'] }, 'shipping.invalid_prefixes'],
    [{ rates: Array.from({ length: 101 }, () => rate()) }, 'shipping.invalid_rate'],
    [{ rates: [rate({ priceCents: -1 })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ transitDaysMin: 3, transitDaysMax: 2 })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ transitDaysMax: 61 })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ validFrom: MONDAY_10AM, validTo: MONDAY_10AM })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ minWeightGrams: 0 })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ extraPerKgCents: 100 })] }, 'shipping.invalid_rate'],
    [
      { rates: [rate({ type: 'weight_based', minWeightGrams: 2000, maxWeightGrams: 1000 })] },
      'shipping.invalid_rate',
    ],
    [{ rates: [rate({ type: 'weight_based', minOrderCents: 1 })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ type: 'weight_based', extraPerKgCents: -5 })] }, 'shipping.invalid_rate'],
    [
      { rates: [rate({ type: 'order_value', minOrderCents: 10000, maxOrderCents: 5000 })] },
      'shipping.invalid_rate',
    ],
    [{ rates: [rate({ type: 'order_value', maxWeightGrams: 5 })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ type: 'order_value', extraPerKgCents: 1 })] }, 'shipping.invalid_rate'],
    [{ rates: [rate({ type: 'by_volume' as never })] }, 'shipping.invalid_rate'],
  ])('rechaza %o', (overrides: Partial<ShippingZoneDefinition>, code: string) => {
    const result = ShippingZone.create('z1', zoneDef(overrides));
    expect(result.ok ? null : result.error.code).toBe(code);
  });

  it('completa el mínimo de los rangos y edita', () => {
    const z = ShippingZone.restore(
      zone('z1', {
        rates: [
          rate({ type: 'weight_based', maxWeightGrams: 5000, extraPerKgCents: 200 }),
          rate({ methodId: 'm-express', type: 'order_value', maxOrderCents: 9999 }),
        ],
      }),
    );
    expect(z.snapshot.rates.map((r) => [r.minWeightGrams, r.minOrderCents])).toEqual([
      [0, null],
      [null, 0],
    ]);
    expect(z.methodIds).toEqual(['m-standard', 'm-express']);
    expect(z.update(zoneDef({ name: 'Lima A', isActive: false })).ok).toBe(true);
    expect(z.snapshot).toMatchObject({ name: 'Lima A', isActive: false, id: 'z1', version: 0 });
    expect(z.version).toBe(0);
    expect(z.update(zoneDef({ ubigeoPrefixes: ['x'] })).ok).toBe(false);
  });
});

describe('cotización', () => {
  const STANDARD = method('m-standard', { preparationDays: 1 });
  const EXPRESS = method('m-express', {
    code: 'express',
    kind: 'express',
    preparationDays: 0,
    cutoffTime: '12:00',
    sortOrder: 20,
  });
  const PICKUP = method('m-pickup', { code: 'tienda', kind: 'store_pickup', preparationDays: 0 });

  it('la zona con el prefijo más largo gana; a igual largo, la de mayor prioridad y luego el código', () => {
    const zones = [
      zone('lima', { code: 'LIMA', ubigeoPrefixes: ['15'] }),
      zone('lima-a', { code: 'LIMA-A', ubigeoPrefixes: ['150122'] }),
      zone('callao', { code: 'CALLAO', ubigeoPrefixes: ['0701'] }),
      zone('callao-b', { code: 'CALLAO-B', ubigeoPrefixes: ['0701'], priority: 5 }),
      zone('lima-x', { code: 'LIMA-X', ubigeoPrefixes: ['150122'], isActive: false }),
      zone('aaa', { code: 'AAA', ubigeoPrefixes: ['1501'] }),
      zone('bbb', { code: 'BBB', ubigeoPrefixes: ['1501'] }),
    ];
    expect(resolveZone('150122', zones)?.code).toBe('LIMA-A');
    expect(resolveZone('150101', zones)?.code).toBe('AAA');
    expect(resolveZone('150501', zones)?.code).toBe('LIMA');
    expect(resolveZone('070101', zones)?.code).toBe('CALLAO-B');
    expect(resolveZone('040101', zones)).toBeNull();
  });

  it('precio por tarifa: plana, por monto y por peso con extra por kg; vigencia y activa', () => {
    const p = parcel({ weightGrams: 3200, merchandiseCents: 15000 });
    expect(ratePrice(rate(), p, MONDAY_10AM)).toBe(1000);
    expect(ratePrice(rate({ isActive: false }), p, MONDAY_10AM)).toBeNull();
    expect(ratePrice(rate({ validFrom: new Date('2026-12-15T00:00:00Z') }), p, MONDAY_10AM)).toBeNull();
    expect(ratePrice(rate({ validTo: MONDAY_10AM }), p, MONDAY_10AM)).toBeNull();
    expect(
      ratePrice(
        rate({ validFrom: new Date('2026-12-01T00:00:00Z'), validTo: new Date('2026-12-31T00:00:00Z') }),
        p,
        MONDAY_10AM,
      ),
    ).toBe(1000);
    const byValue = rate({
      type: 'order_value',
      minOrderCents: 10000,
      maxOrderCents: 19999,
      priceCents: 500,
    });
    expect(ratePrice(byValue, p, MONDAY_10AM)).toBe(500);
    expect(ratePrice(byValue, parcel({ merchandiseCents: 9999 }), MONDAY_10AM)).toBeNull();
    expect(ratePrice(byValue, parcel({ merchandiseCents: 20000 }), MONDAY_10AM)).toBeNull();
    expect(ratePrice({ ...byValue, minOrderCents: null, maxOrderCents: null }, p, MONDAY_10AM)).toBe(500);
    const byWeight = rate({
      type: 'weight_based',
      minWeightGrams: 1000,
      maxWeightGrams: 5000,
      extraPerKgCents: 250,
    });
    // 3,2 kg: 2,2 kg sobre el mínimo → 3 kg (o fracción) de extra.
    expect(ratePrice(byWeight, p, MONDAY_10AM)).toBe(1000 + 3 * 250);
    expect(ratePrice(byWeight, parcel({ weightGrams: 1000 }), MONDAY_10AM)).toBe(1000);
    expect(ratePrice(byWeight, parcel({ weightGrams: 999 }), MONDAY_10AM)).toBeNull();
    expect(ratePrice(byWeight, parcel({ weightGrams: 5001 }), MONDAY_10AM)).toBeNull();
    expect(ratePrice(byWeight, parcel({ weightGrams: null }), MONDAY_10AM)).toBeNull();
    expect(
      ratePrice(
        { ...byWeight, minWeightGrams: null, maxWeightGrams: null, extraPerKgCents: null },
        p,
        MONDAY_10AM,
      ),
    ).toBe(1000);
  });

  it('ventana de entrega en días hábiles con hora de corte y feriados', () => {
    const transit = { transitDaysMin: 1, transitDaysMax: 3 };
    // Lunes 10:00, 1 día de preparación: despacha el martes; llega mié–vie.
    expect(
      deliveryWindow({ cutoffTime: null, preparationDays: 1 }, transit, MONDAY_10AM, NO_HOLIDAYS),
    ).toEqual({
      from: '2026-12-16',
      to: '2026-12-18',
    });
    // Express antes del corte (12:00): despacha hoy; después del corte, mañana.
    const express = { cutoffTime: '12:00', preparationDays: 0 };
    const sameDay = { transitDaysMin: 0, transitDaysMax: 1 };
    expect(deliveryWindow(express, sameDay, MONDAY_10AM, NO_HOLIDAYS)).toEqual({
      from: '2026-12-14',
      to: '2026-12-15',
    });
    const at1pm = new Date('2026-12-14T18:00:00Z');
    expect(deliveryWindow(express, sameDay, at1pm, NO_HOLIDAYS)).toEqual({
      from: '2026-12-15',
      to: '2026-12-16',
    });
    // 23:30 del domingo en Lima (04:30 UTC del lunes): cuenta desde el lunes.
    const sundayNight = new Date('2026-12-14T04:30:00Z');
    expect(deliveryWindow(express, sameDay, sundayNight, NO_HOLIDAYS)).toEqual({
      from: '2026-12-14',
      to: '2026-12-15',
    });
    // Viernes 24/12 con el 25 feriado: el siguiente hábil es el lunes 28.
    const christmasEve = new Date('2026-12-24T20:00:00Z');
    expect(
      deliveryWindow(
        { cutoffTime: null, preparationDays: 1 },
        { transitDaysMin: 1, transitDaysMax: 1 },
        christmasEve,
        new Set(['2026-12-25']),
      ),
    ).toEqual({ from: '2026-12-29', to: '2026-12-29' });
  });

  it('ofrece cada método con su tarifa más barata, del más barato al más caro', () => {
    const lima = zone('lima', {
      code: 'LIMA',
      ubigeoPrefixes: ['15'],
      rates: [
        rate({ priceCents: 1500 }),
        rate({ type: 'order_value', minOrderCents: 10000, priceCents: 900 }),
        rate({ methodId: 'm-express', priceCents: 900, transitDaysMin: 0, transitDaysMax: 0 }),
        rate({ methodId: 'm-pickup', priceCents: 0 }),
        rate({ methodId: 'm-unknown', priceCents: 1 }),
      ],
    });
    const quote = quoteShipping({
      ubigeoCode: '150122',
      zones: [lima],
      methods: [STANDARD, EXPRESS, PICKUP, method('m-off', { code: 'off', isActive: false })],
      parcel: parcel(),
      now: MONDAY_10AM,
      holidays: NO_HOLIDAYS,
    });
    expect(quote.zone).toEqual({ id: 'lima', code: 'LIMA', name: 'Lima Metropolitana A' });
    expect(quote.options).toEqual([
      {
        methodId: 'm-standard',
        methodCode: 'standard',
        name: 'Envío a domicilio',
        kind: 'home_delivery',
        description: null,
        priceCents: 900,
        delivery: { from: '2026-12-16', to: '2026-12-17' },
      },
      expect.objectContaining({
        methodCode: 'express',
        priceCents: 900,
        delivery: { from: '2026-12-14', to: '2026-12-14' },
      }),
    ]);
  });

  it('sin zona o sin tarifa aplicable no hay opciones', () => {
    const lima = zone('lima', {
      ubigeoPrefixes: ['15'],
      rates: [rate({ type: 'weight_based', maxWeightGrams: 1000 })],
    });
    const base = {
      zones: [lima],
      methods: [STANDARD],
      parcel: parcel(),
      now: MONDAY_10AM,
      holidays: NO_HOLIDAYS,
    };
    expect(quoteShipping({ ...base, ubigeoCode: '040101' })).toEqual({ zone: null, options: [] });
    expect(quoteShipping({ ...base, ubigeoCode: '150122' }).options).toEqual([]);
  });
});

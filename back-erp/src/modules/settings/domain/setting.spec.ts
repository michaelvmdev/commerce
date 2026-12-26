import {
  isEffectiveOn,
  type NewSettingVersion,
  prepareSettingVersion,
  selectEffective,
  settingsSnapshot,
  valueOf,
  type Setting,
} from './setting';

const tax = (key: string, value: string, validFrom: string, validTo: string | null = null): Setting => ({
  kind: 'tax_parameter',
  key,
  decimalValue: value,
  jsonValue: null,
  validFrom,
  validTo,
  notes: null,
});

const policy = (key: string, value: unknown, validFrom: string): Setting => ({
  kind: 'business_policy',
  key,
  decimalValue: null,
  jsonValue: value,
  validFrom,
  validTo: null,
  notes: null,
});

describe('Setting', () => {
  const uit2025 = tax('uit', '5350', '2025-01-01', '2025-12-31');
  const uit2026 = tax('uit', '5500', '2026-01-01');

  it('está vigente entre validFrom y validTo inclusive', () => {
    expect(isEffectiveOn(uit2025, '2025-01-01')).toBe(true);
    expect(isEffectiveOn(uit2025, '2025-12-31')).toBe(true);
    expect(isEffectiveOn(uit2025, '2026-01-01')).toBe(false);
    expect(isEffectiveOn(uit2026, '2030-01-01')).toBe(true);
    expect(isEffectiveOn(uit2026, '2025-12-31')).toBe(false);
  });

  it('elige el valor vigente por clave según la fecha', () => {
    const all = [uit2025, uit2026, tax('igv_rate', '0.18', '2011-03-01')];
    expect(selectEffective(all, '2025-06-01').map((s) => `${s.key}=${s.decimalValue}`)).toEqual([
      'igv_rate=0.18',
      'uit=5350',
    ]);
    expect(selectEffective(all, '2026-12-10').find((s) => s.key === 'uit')?.decimalValue).toBe('5500');
  });

  it('un cambio programado a futuro gana desde su fecha sin cortar el anterior', () => {
    const current = tax('igv_rate', '0.18', '2011-03-01');
    const scheduled = tax('igv_rate', '0.16', '2027-07-01');
    expect(selectEffective([scheduled, current], '2027-06-30')[0]?.decimalValue).toBe('0.18');
    expect(selectEffective([current, scheduled], '2027-07-01')[0]?.decimalValue).toBe('0.16');
  });

  it('distingue la misma clave en tipos distintos y ordena por tipo y clave', () => {
    const result = selectEffective([policy('x', 1, '2026-01-01'), tax('x', '2', '2026-01-01')], '2026-06-01');
    expect(result.map((s) => s.kind)).toEqual(['business_policy', 'tax_parameter']);
  });

  it('valueOf expone el número exacto o el JSON', () => {
    expect(valueOf(tax('igv_rate', '0.18', '2011-03-01'))).toBe('0.18');
    expect(valueOf(policy('match', { percent: 1 }, '2026-01-01'))).toEqual({ percent: 1 });
  });
});

describe('nueva versión de un parámetro', () => {
  const TODAY = '2026-12-17';
  const base: NewSettingVersion = {
    kind: 'tax_parameter',
    key: 'igv_rate',
    value: 0.18,
    validFrom: '2027-01-01',
    validTo: null,
    notes: ' Cambio de tasa ',
  };
  const code = (input: Partial<NewSettingVersion>) => {
    const result = prepareSettingVersion({ ...base, ...input }, TODAY);
    return result.ok ? null : result.error.code;
  };

  it('normaliza decimales exactos, el motivo y acepta hoy como inicio', () => {
    expect(prepareSettingVersion({ ...base, value: '0.1800', validFrom: TODAY }, TODAY)).toEqual({
      ok: true,
      value: {
        kind: 'tax_parameter',
        key: 'igv_rate',
        decimalValue: '0.18',
        jsonValue: null,
        validFrom: TODAY,
        validTo: null,
        notes: 'Cambio de tasa',
      },
    });
    const uit = prepareSettingVersion({ ...base, key: 'uit', value: 5600 }, TODAY);
    expect(uit.ok && uit.value.decimalValue).toBe('5600');
    const types = prepareSettingVersion(
      { ...base, key: 'detraction_types', value: [{ code: '037' }] },
      TODAY,
    );
    expect(types.ok && types.value).toMatchObject({ decimalValue: null, jsonValue: [{ code: '037' }] });
    const policy = prepareSettingVersion(
      { ...base, kind: 'business_policy', key: 'return_window_days', value: 15, validTo: '2027-06-30' },
      TODAY,
    );
    expect(policy.ok && policy.value).toMatchObject({ jsonValue: 15, validTo: '2027-06-30' });
  });

  it('rechaza cambios retroactivos, vigencias invertidas, claves y valores inválidos y sin motivo', () => {
    expect(code({ validFrom: '2026-12-16' })).toBe('settings.retroactive_change');
    expect(code({ validTo: '2026-12-31' })).toBe('settings.invalid_validity');
    expect(code({ key: 'IGV' })).toBe('settings.invalid_key');
    expect(code({ notes: ' a ' })).toBe('settings.reason_required');
    expect(code({ key: 'uit', value: -1 })).toBe('settings.invalid_value');
    expect(code({ key: 'uit', value: 'mucho' })).toBe('settings.invalid_value');
    expect(code({ key: 'uit', value: null })).toBe('settings.invalid_value');
    expect(code({ kind: 'business_policy', key: 'x_policy', value: null })).toBe('settings.invalid_value');
  });

  it('valida el tipo y el rango de las claves que usa la tienda', () => {
    expect(code({ value: 1.5 })).toBe('settings.invalid_value');
    expect(code({ value: 0 })).toBe('settings.invalid_value');
    expect(code({ kind: 'business_policy' })).toBe('settings.wrong_kind');
    expect(code({ kind: 'tax_parameter', key: 'return_window_days', value: 30 })).toBe('settings.wrong_kind');
    expect(code({ kind: 'business_policy', key: 'return_window_days', value: 0 })).toBe(
      'settings.invalid_value',
    );
    expect(code({ kind: 'business_policy', key: 'return_window_days', value: 7.5 })).toBe(
      'settings.invalid_value',
    );
    expect(code({ kind: 'business_policy', key: 'pending_payment_expiry_minutes', value: 2 })).toBe(
      'settings.invalid_value',
    );
    expect(code({ kind: 'business_policy', key: 'pending_payment_expiry_minutes', value: 45 })).toBeNull();
    // Caja de la tienda física.
    const pos = (key: string, value: unknown) => code({ kind: 'business_policy', key, value });
    expect(pos('pos_max_discount_percent', 12.5)).toBeNull();
    expect(pos('pos_max_discount_percent', 0)).toBeNull();
    expect(pos('pos_max_discount_percent', 10.555)).toBe('settings.invalid_value');
    expect(pos('pos_max_discount_percent', 101)).toBe('settings.invalid_value');
    expect(pos('pos_max_discount_percent', '10')).toBe('settings.invalid_value');
    expect(pos('pos_cash_difference_tolerance_cents', 500)).toBeNull();
    expect(pos('pos_cash_difference_tolerance_cents', -1)).toBe('settings.invalid_value');
    // Tickets de soporte de la tienda.
    expect(pos('support_business_hours', { mon: ['09:00', '18:00'] })).toBeNull();
    expect(pos('support_business_hours', { mon: ['18:00', '09:00'] })).toBe('settings.invalid_value');
    const target = (firstResponseMinutes: number, resolutionMinutes: number) => ({
      firstResponseMinutes,
      resolutionMinutes,
    });
    const sla = {
      low: target(960, 2700),
      normal: target(480, 1620),
      high: target(240, 960),
      urgent: target(120, 480),
    };
    expect(pos('support_sla_targets', sla)).toBeNull();
    expect(pos('support_sla_targets', { ...sla, urgent: target(600, 900) })).toBe('settings.invalid_value');
  });

  it('arma la foto de las claves pedidas: vigentes y futuras, en orden', () => {
    const snapshot = settingsSnapshot(
      [
        tax('igv_rate', '0.19', '2027-01-01'),
        tax('igv_rate', '0.18', '2011-03-01'),
        tax('igv_rate', '0.17', '2000-01-01', '2011-02-28'),
        tax('uit', '5500', '2026-01-01'),
        policy('return_window_days', 30, '2026-01-01'),
      ],
      ['igv_rate', 'return_window_days'],
      '2026-12-17',
    );
    expect(snapshot).toEqual([
      { kind: 'tax_parameter', key: 'igv_rate', value: '0.18', validFrom: '2011-03-01', validTo: null },
      { kind: 'tax_parameter', key: 'igv_rate', value: '0.19', validFrom: '2027-01-01', validTo: null },
      {
        kind: 'business_policy',
        key: 'return_window_days',
        value: 30,
        validFrom: '2026-01-01',
        validTo: null,
      },
    ]);
  });
});

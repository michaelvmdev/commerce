import { isEffectiveOn, selectEffective, valueOf, type Setting } from './setting';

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

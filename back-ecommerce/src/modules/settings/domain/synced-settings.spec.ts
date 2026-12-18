import { combineOutcomes, groupSyncedChanges, validSyncedCompany } from './synced-settings';

const change = (key: string, value: unknown, validFrom = '2026-01-01', validTo: string | null = null) => ({
  key,
  value,
  validFrom,
  validTo,
});

describe('configuración copiada del ERP', () => {
  it('agrupa por clave, ignora las que la tienda no usa y acepta decimales como texto', () => {
    const grouped = groupSyncedChanges([
      change('igv_rate', '0.18', '2011-03-01'),
      change('igv_rate', 0.19, '2027-01-01'),
      change('return_window_days', 15),
      change('uit', 5500),
    ]);
    expect(grouped.ok && [...grouped.value.entries()]).toEqual([
      [
        'igv_rate',
        [
          { validFrom: '2011-03-01', validTo: null, value: '0.18' },
          { validFrom: '2027-01-01', validTo: null, value: 0.19 },
        ],
      ],
      ['return_window_days', [{ validFrom: '2026-01-01', validTo: null, value: 15 }]],
    ]);
  });

  it('rechaza valores fuera de rango, vigencias invertidas e inicios repetidos', () => {
    const code = (changes: ReturnType<typeof change>[]) => {
      const result = groupSyncedChanges(changes);
      return result.ok ? null : result.error.code;
    };
    expect(code([change('igv_rate', '1.5')])).toBe('settings.invalid_synced_value');
    expect(code([change('igv_rate', 'mucho')])).toBe('settings.invalid_synced_value');
    expect(code([change('return_window_days', 0)])).toBe('settings.invalid_synced_value');
    expect(code([change('pending_payment_expiry_minutes', 2)])).toBe('settings.invalid_synced_value');
    expect(code([change('pending_payment_expiry_minutes', 45)])).toBeNull();
    expect(code([change('return_window_days', 30, '2026-02-01', '2026-01-01')])).toBe(
      'settings.invalid_synced_value',
    );
    expect(code([change('return_window_days', 30), change('return_window_days', 15)])).toBe(
      'settings.invalid_synced_value',
    );
  });

  it('exige un RUC válido en los datos de la empresa', () => {
    const profile = {
      ruc: '20100070970',
      legalName: 'Comercio Perú S.A.C.',
      tradeName: null,
      fiscalAddress: 'Av. Larco 123',
      email: null,
      phone: null,
      website: null,
    };
    expect(validSyncedCompany(profile).ok).toBe(true);
    expect(validSyncedCompany({ ...profile, ruc: '20100070971' }).ok).toBe(false);
  });

  it('combina el resultado de varias claves', () => {
    expect(combineOutcomes(['duplicate', 'applied'])).toBe('applied');
    expect(combineOutcomes(['duplicate', 'duplicate'])).toBe('duplicate');
    expect(combineOutcomes(['duplicate', 'stale'])).toBe('stale');
    expect(combineOutcomes([])).toBe('stale');
  });
});

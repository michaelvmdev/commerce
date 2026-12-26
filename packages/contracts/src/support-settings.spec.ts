import { ECOMMERCE_SETTING_KEYS, isSupportSlaTargets } from './index';

describe('Plazos del SLA de soporte', () => {
  const targets = {
    low: { firstResponseMinutes: 960, resolutionMinutes: 2_700 },
    normal: { firstResponseMinutes: 480, resolutionMinutes: 1_620 },
    high: { firstResponseMinutes: 240, resolutionMinutes: 960 },
    urgent: { firstResponseMinutes: 120, resolutionMinutes: 480 },
  };

  it('acepta las cuatro prioridades con plazos ordenados', () => {
    expect(isSupportSlaTargets(targets)).toBe(true);
    expect(ECOMMERCE_SETTING_KEYS).toContain('support_sla_targets');
    expect(ECOMMERCE_SETTING_KEYS).toContain('support_business_hours');
  });

  it('rechaza formas y valores inválidos', () => {
    expect(isSupportSlaTargets(null)).toBe(false);
    expect(isSupportSlaTargets([])).toBe(false);
    expect(isSupportSlaTargets({ ...targets, extra: targets.low })).toBe(false);
    const { urgent: _urgent, ...missing } = targets;
    expect(isSupportSlaTargets({ ...missing, other: targets.urgent })).toBe(false);
    expect(isSupportSlaTargets({ ...targets, urgent: null })).toBe(false);
    expect(isSupportSlaTargets({ ...targets, urgent: { firstResponseMinutes: 60 } })).toBe(false);
    expect(
      isSupportSlaTargets({ ...targets, urgent: { firstResponseMinutes: 60, resolutionMinutes: 120, x: 1 } }),
    ).toBe(false);
    expect(
      isSupportSlaTargets({ ...targets, urgent: { firstResponseMinutes: 0, resolutionMinutes: 480 } }),
    ).toBe(false);
    expect(
      isSupportSlaTargets({ ...targets, urgent: { firstResponseMinutes: 1.5, resolutionMinutes: 480 } }),
    ).toBe(false);
    expect(
      isSupportSlaTargets({ ...targets, urgent: { firstResponseMinutes: 500, resolutionMinutes: 480 } }),
    ).toBe(false);
    // Urgente con un plazo más largo que alta.
    expect(
      isSupportSlaTargets({ ...targets, urgent: { firstResponseMinutes: 300, resolutionMinutes: 480 } }),
    ).toBe(false);
    expect(
      isSupportSlaTargets({ ...targets, urgent: { firstResponseMinutes: 120, resolutionMinutes: 1_000 } }),
    ).toBe(false);
  });
});

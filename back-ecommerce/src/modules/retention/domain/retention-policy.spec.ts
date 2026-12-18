import { ECOMMERCE_RETENTION_RULES, RETENTION_LIMITS, retentionCutoff } from './retention-policy';

describe('política de retención', () => {
  it('calcula el corte restando los días que se conserva', () => {
    const now = new Date('2026-12-17T12:00:00Z');
    expect(retentionCutoff({ keepDays: 30 }, now)).toEqual(new Date('2026-11-17T12:00:00Z'));
    expect(retentionCutoff({ keepDays: 0 }, now)).toEqual(now);
  });

  it('tiene reglas con código único, plazo y descripción', () => {
    const codes = ECOMMERCE_RETENTION_RULES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const rule of ECOMMERCE_RETENTION_RULES) {
      expect(rule.keepDays).toBeGreaterThanOrEqual(0);
      expect(rule.description.length).toBeGreaterThan(10);
      expect(['delete', 'scrub']).toContain(rule.action);
    }
  });

  it('limpia las variables de los correos antes de borrar el registro', () => {
    const byCode = new Map(ECOMMERCE_RETENTION_RULES.map((r) => [r.code, r] as const));
    expect(byCode.get('notification_variables')!.keepDays).toBeLessThan(
      byCode.get('notification_log')!.keepDays,
    );
    expect(byCode.get('payment_attempt_network')!.action).toBe('scrub');
    expect(byCode.get('order_network')!.action).toBe('scrub');
  });

  it('acota cada corrida', () => {
    expect(RETENTION_LIMITS.batchSize * RETENTION_LIMITS.maxBatchesPerRule).toBeLessThanOrEqual(50_000);
  });
});

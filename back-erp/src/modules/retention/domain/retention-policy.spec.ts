import { ERP_RETENTION_RULES, RETENTION_LIMITS, retentionCutoff } from './retention-policy';

describe('política de retención', () => {
  it('calcula el corte restando los días que se conserva', () => {
    const now = new Date('2026-12-17T12:00:00Z');
    expect(retentionCutoff({ keepDays: 30 }, now)).toEqual(new Date('2026-11-17T12:00:00Z'));
    expect(retentionCutoff({ keepDays: 0 }, now)).toEqual(now);
  });

  it('tiene reglas con código único, plazo y descripción', () => {
    const codes = ERP_RETENTION_RULES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const rule of ERP_RETENTION_RULES) {
      expect(rule.keepDays).toBeGreaterThanOrEqual(0);
      expect(rule.description.length).toBeGreaterThan(10);
      expect(['delete', 'scrub']).toContain(rule.action);
    }
  });

  it('borra las claves de idempotencia apenas vencen y los eventos entregados al mes', () => {
    const byCode = new Map(ERP_RETENTION_RULES.map((r) => [r.code, r] as const));
    expect(byCode.get('idempotency_keys')!.keepDays).toBe(0);
    expect(byCode.get('outbox_published')!.keepDays).toBe(30);
    expect(ERP_RETENTION_RULES.every((r) => r.action === 'delete')).toBe(true);
  });

  it('acota cada corrida', () => {
    expect(RETENTION_LIMITS.batchSize * RETENTION_LIMITS.maxBatchesPerRule).toBeLessThanOrEqual(50_000);
  });
});

import { NO_STAFF_ALERT_FINDING, type StaffAlertFinding, staffAlertSchema } from '@commerce/contracts';
import { FixedClock } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { ECOMMERCE_ALERT_RULES, type EcommerceAlertCode, toStaffAlert } from '../domain/staff-alerts';
import {
  type AlertSource,
  EcommerceAlertCalculator,
  GetMyStaffAlertsHandler,
  ReportStaffAlertsHandler,
} from './staff-alerts';

const NOW = new Date('2026-12-18T11:45:00Z');

class FakeSource implements AlertSource {
  readonly calls: EcommerceAlertCode[] = [];
  constructor(private readonly findings: Partial<Record<EcommerceAlertCode, StaffAlertFinding>>) {}
  find(code: EcommerceAlertCode): Promise<StaffAlertFinding> {
    this.calls.push(code);
    return Promise.resolve(this.findings[code] ?? NO_STAFF_ALERT_FINDING);
  }
}

const finding = (count: number, oldestAt: Date | null = null): StaffAlertFinding => ({
  count,
  oldestAt,
  items: [],
});

function staff(permissions: string[]): AuthenticatedStaff {
  return { userId: 'u-1', email: 'a@b.pe', name: 'Ana', amr: ['pwd'], pending: [], permissions };
}

describe('reglas de avisos de la tienda', () => {
  it('códigos únicos, permisos de la tienda y avisos válidos para el contrato', () => {
    const codes = ECOMMERCE_ALERT_RULES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const rule of ECOMMERCE_ALERT_RULES) {
      expect(rule.permission.startsWith('ecommerce:')).toBe(true);
      const alert = toStaffAlert(rule, finding(1));
      expect(staffAlertSchema.safeParse(alert).success).toBe(true);
      expect(alert!.system).toBe('ecommerce');
    }
  });
});

describe('bandeja de avisos de la tienda', () => {
  it('solo consulta las reglas de mis permisos y ordena por gravedad y antigüedad', async () => {
    const source = new FakeSource({
      'payments.refunds_unresolved': finding(1, new Date('2026-12-10T00:00:00Z')),
      'payments.disputes_open': finding(2),
      'returns.to_refund': finding(1, new Date('2026-12-01T00:00:00Z')),
      'returns.pending_approval': finding(5),
    });
    const handler = new GetMyStaffAlertsHandler(new EcommerceAlertCalculator(source), new FixedClock(NOW));
    const view = await handler.execute({ staff: staff(['ecommerce:payments.refund']) });
    expect(view.generatedAt).toBe(NOW.toISOString());
    expect(view.alerts.map((a) => a.code)).toEqual([
      'payments.disputes_open',
      'returns.to_refund',
      'payments.refunds_unresolved',
    ]);
    expect(source.calls).not.toContain('returns.pending_approval');
  });
});

describe('foto diaria para el ERP', () => {
  it('escribe StaffAlertsReported con todos los avisos y la versión en milisegundos', async () => {
    const published: OutboxMessage[] = [];
    const source = new FakeSource({
      'returns.pending_approval': finding(2),
      'notifications.failed': finding(1),
    });
    const handler = new ReportStaffAlertsHandler(
      new EcommerceAlertCalculator(source),
      { publish: (message) => Promise.resolve(void published.push(message)) },
      new FixedClock(NOW),
      { next: () => '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b' },
    );
    const view = await handler.execute();
    expect(view).toEqual({
      eventId: '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b',
      reportedAt: NOW.toISOString(),
      alerts: 2,
    });
    expect(source.calls).toHaveLength(ECOMMERCE_ALERT_RULES.length);
    expect(published).toEqual([
      expect.objectContaining({
        eventType: 'StaffAlertsReported',
        eventVersion: 1,
        aggregateType: 'staff_alert_report',
        aggregateId: 'ecommerce',
        occurredAt: NOW,
        payload: expect.objectContaining({ version: NOW.getTime(), reportedAt: NOW.toISOString() }),
      }),
    ]);
  });

  it('reporta aunque no haya avisos (así el ERP sabe que la tienda está viva)', async () => {
    const published: OutboxMessage[] = [];
    const handler = new ReportStaffAlertsHandler(
      new EcommerceAlertCalculator(new FakeSource({})),
      { publish: (message) => Promise.resolve(void published.push(message)) },
      new FixedClock(NOW),
      { next: () => '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6c' },
    );
    expect((await handler.execute()).alerts).toBe(0);
    expect(published).toHaveLength(1);
  });
});

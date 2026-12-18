import { createIntegrationEvent, type StaffAlert, staffAlertsReportedV1 } from '@commerce/contracts';
import { FixedClock } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type EmailMessage, type EmailSender } from '../../../shared/application/email';
import { type EcommerceEventOutcome } from '../../../shared/application/ecommerce-events';
import { type AlertFinding, type ErpAlertCode, NO_FINDING } from '../domain/staff-alerts';
import {
  type AlertSource,
  type DigestLog,
  ErpAlertCalculator,
  GetMyStaffAlertsHandler,
  SendStaffAlertDigestsHandler,
  type StaffRecipient,
  type StoreAlertReport,
  type StoreAlertReports,
  StaffAlertReportEvents,
} from './staff-alerts';

const NOW = new Date('2026-12-18T12:00:00Z');
const DAY = '2026-12-18';

class FakeSource implements AlertSource {
  readonly calls: { code: ErpAlertCode; userId: string | null }[] = [];
  constructor(
    private readonly findings: Partial<Record<ErpAlertCode, AlertFinding>>,
    private readonly personal: Record<string, number> = {},
  ) {}

  find(code: ErpAlertCode, context: { now: Date; userId: string | null }): Promise<AlertFinding> {
    this.calls.push({ code, userId: context.userId });
    if (code === 'approvals.to_decide') {
      const count = context.userId === null ? 0 : (this.personal[context.userId] ?? 0);
      return Promise.resolve(count === 0 ? NO_FINDING : { count, oldestAt: null, items: [] });
    }
    return Promise.resolve(this.findings[code] ?? NO_FINDING);
  }
}

class FakeReports implements StoreAlertReports {
  constructor(public report: StoreAlertReport | null = null) {}
  latest(): Promise<StoreAlertReport | null> {
    return Promise.resolve(this.report);
  }
  save(report: StoreAlertReport): Promise<EcommerceEventOutcome> {
    if (this.report !== null && this.report.version >= report.version) {
      return Promise.resolve(this.report.version === report.version ? 'duplicate' : 'stale');
    }
    this.report = report;
    return Promise.resolve('applied');
  }
}

class FakeDigestLog implements DigestLog {
  readonly rows = new Map<string, { status: string; error?: string; messageId?: string | null }>();
  claim(userId: string, date: string): Promise<boolean> {
    const key = `${userId}:${date}`;
    const row = this.rows.get(key);
    if (row !== undefined && row.status !== 'failed') return Promise.resolve(false);
    this.rows.set(key, { status: 'sending' });
    return Promise.resolve(true);
  }
  markSent(userId: string, date: string, messageId: string | null): Promise<void> {
    this.rows.set(`${userId}:${date}`, { status: 'sent', messageId });
    return Promise.resolve();
  }
  markFailed(userId: string, date: string, error: string): Promise<void> {
    this.rows.set(`${userId}:${date}`, { status: 'failed', error });
    return Promise.resolve();
  }
}

class FakeEmail implements EmailSender {
  readonly provider = 'fake';
  readonly sent: EmailMessage[] = [];
  failFor = new Set<string>();
  /** Algunos SDK rechazan con algo que no es `Error`. */
  rejectWithText = false;
  send(message: EmailMessage) {
    if (this.failFor.has(message.to)) {
      return Promise.reject(this.rejectWithText ? 'timeout' : new Error('Resend respondió 500'));
    }
    this.sent.push(message);
    return Promise.resolve({ messageId: `msg-${this.sent.length}` });
  }
}

const finding = (count: number, oldestAt: Date | null = null): AlertFinding => ({
  count,
  oldestAt,
  items: [],
});

function staff(permissions: string[]): AuthenticatedStaff {
  return { userId: 'u-1', email: 'a@b.pe', name: 'Ana', amr: ['pwd'], pending: [], permissions };
}

const storeAlert = (overrides: Partial<StaffAlert> = {}): StaffAlert => ({
  code: 'returns.pending_approval',
  system: 'ecommerce',
  severity: 'warning',
  permission: 'ecommerce:returns.manage',
  title: '1 devolución por aprobar',
  count: 1,
  oldestAt: null,
  items: [],
  ...overrides,
});

describe('bandeja de avisos del ERP', () => {
  it('solo consulta las reglas de mis permisos y ordena por gravedad', async () => {
    const source = new FakeSource({
      'complaints.due_soon': finding(1),
      'complaints.overdue': finding(2),
      'sales.to_dispatch': finding(3),
    });
    const handler = new GetMyStaffAlertsHandler(new ErpAlertCalculator(source), new FixedClock(NOW));
    const view = await handler.execute({ staff: staff(['erp:complaints.manage']) });
    expect(view.generatedAt).toBe(NOW.toISOString());
    expect(view.alerts.map((a) => a.code)).toEqual(['complaints.overdue', 'complaints.due_soon']);
    expect(new Set(source.calls.map((c) => c.code))).toEqual(
      new Set(['complaints.overdue', 'complaints.due_soon', 'complaints.unassigned']),
    );
  });

  it('las aprobaciones por decidir dependen de quién consulta', async () => {
    const source = new FakeSource({}, { 'u-1': 2 });
    const handler = new GetMyStaffAlertsHandler(new ErpAlertCalculator(source), new FixedClock(NOW));
    const view = await handler.execute({ staff: staff(['erp:approvals.decide']) });
    expect(view.alerts).toEqual([expect.objectContaining({ code: 'approvals.to_decide', count: 2 })]);
    expect(source.calls).toEqual([{ code: 'approvals.to_decide', userId: 'u-1' }]);
  });
});

describe('resumen diario por correo', () => {
  const admin: StaffRecipient = {
    userId: 'admin',
    email: 'admin@x.pe',
    fullName: 'Admin',
    permissions: ['erp:settings.manage', 'erp:complaints.manage', 'ecommerce:returns.manage'],
  };
  const service: StaffRecipient = {
    userId: 'cs',
    email: 'cs@x.pe',
    fullName: 'Carla',
    permissions: ['erp:complaints.manage', 'ecommerce:returns.manage'],
  };
  const warehouse: StaffRecipient = {
    userId: 'wh',
    email: 'wh@x.pe',
    fullName: 'Wil',
    permissions: ['erp:shipping.write'],
  };
  const manager: StaffRecipient = {
    userId: 'mg',
    email: 'mg@x.pe',
    fullName: 'Mía',
    permissions: ['erp:approvals.decide'],
  };

  function setup(options: {
    findings?: Partial<Record<ErpAlertCode, AlertFinding>>;
    personal?: Record<string, number>;
    report?: StoreAlertReport | null;
    recipients?: StaffRecipient[];
  }) {
    const source = new FakeSource(options.findings ?? {}, options.personal ?? {});
    const reports = new FakeReports(options.report ?? null);
    const log = new FakeDigestLog();
    const email = new FakeEmail();
    const handler = new SendStaffAlertDigestsHandler(
      new ErpAlertCalculator(source),
      { activeRecipients: () => Promise.resolve(options.recipients ?? [admin, service, warehouse, manager]) },
      reports,
      log,
      email,
      'http://localhost:3003/avisos',
      new FixedClock(NOW),
    );
    return { handler, source, log, email };
  }

  const freshReport: StoreAlertReport = {
    reportedAt: new Date('2026-12-18T11:45:00Z'),
    version: 1,
    alerts: [storeAlert()],
  };

  it('manda a cada uno lo suyo (ERP + tienda), sin solo información, con clave por persona y día', async () => {
    const { handler, email, log, source } = setup({
      findings: { 'complaints.overdue': finding(1), 'sales.to_dispatch': finding(4) },
      personal: { mg: 1 },
      report: freshReport,
    });
    const run = await handler.execute();
    expect(run).toEqual({ date: DAY, storeReport: 'fresh', recipients: 4, sent: 3, skipped: 1, failed: 0 });
    expect(email.sent.map((m) => m.to)).toEqual(['admin@x.pe', 'cs@x.pe', 'mg@x.pe']);
    const toService = email.sent[1]!;
    expect(toService.subject).toBe('Avisos del 18/12/2026: 2 por atender (1 crítico)');
    expect(toService.text).toContain('1 devolución por aprobar (Tienda)');
    expect(toService.idempotencyKey).toBe(`staff-digest:cs:${DAY}`);
    expect(email.sent[2]!.text).toContain('1 aprobación por decidir');
    // El almacén solo tenía «por despachar» (información): no recibe correo.
    expect(log.rows.has(`wh:${DAY}`)).toBe(false);
    expect(log.rows.get(`cs:${DAY}`)).toEqual({ status: 'sent', messageId: 'msg-2' });
    // Las reglas compartidas se calculan una vez; las personales, por quien puede decidir.
    expect(source.calls.filter((c) => c.code === 'complaints.overdue')).toHaveLength(1);
    expect(source.calls.filter((c) => c.code === 'approvals.to_decide')).toEqual([
      { code: 'approvals.to_decide', userId: 'mg' },
    ]);
  });

  it('no repite el correo si el Cron corre dos veces el mismo día', async () => {
    const { handler, email } = setup({ findings: { 'complaints.overdue': finding(1) }, report: freshReport });
    await handler.execute();
    const second = await handler.execute();
    expect(second.sent).toBe(0);
    expect(email.sent).toHaveLength(2);
  });

  it('sin foto reciente de la tienda: aviso crítico a los administradores y sin avisos de la tienda', async () => {
    const stale = { ...freshReport, reportedAt: new Date('2026-12-16T11:45:00Z') };
    const { handler, email } = setup({ report: stale });
    const run = await handler.execute();
    expect(run.storeReport).toBe('stale');
    expect(email.sent.map((m) => m.to)).toEqual(['admin@x.pe']);
    expect(email.sent[0]!.text).toContain('La tienda no envía su reporte de avisos desde el 16/12/2026');
    expect(email.sent[0]!.text).not.toContain('devolución');
    expect((await setup({ report: null }).handler.execute()).storeReport).toBe('missing');
  });

  it('un envío fallido se registra y no corta a los demás', async () => {
    const { handler, email, log } = setup({
      findings: { 'complaints.overdue': finding(1) },
      report: freshReport,
    });
    email.failFor.add('admin@x.pe');
    const run = await handler.execute();
    expect(run).toMatchObject({ sent: 1, failed: 1 });
    expect(log.rows.get(`admin:${DAY}`)).toEqual({ status: 'failed', error: 'Resend respondió 500' });
    email.failFor.clear();
    expect((await handler.execute()).sent).toBe(1);
  });

  it('registra también los rechazos que no son Error', async () => {
    const { handler, email, log } = setup({
      findings: { 'complaints.overdue': finding(1) },
      report: freshReport,
    });
    email.failFor.add('cs@x.pe');
    email.rejectWithText = true;
    expect((await handler.execute()).failed).toBe(1);
    expect(log.rows.get(`cs:${DAY}`)).toEqual({ status: 'failed', error: 'timeout' });
  });
});

describe('foto de avisos de la tienda', () => {
  const event = (version: number) =>
    createIntegrationEvent(
      staffAlertsReportedV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b', occurredAt: '2026-12-18T11:45:00.000Z' },
      {
        reportedAt: '2026-12-18T11:45:00.000Z',
        alerts: [{ ...storeAlert(), system: 'ecommerce' as const }],
        version,
      },
    );

  it('guarda la más nueva y descarta repetidas o atrasadas', async () => {
    const reports = new FakeReports();
    const consumer = new StaffAlertReportEvents(reports);
    expect(consumer.eventTypes).toEqual(['StaffAlertsReported']);
    expect(await consumer.handle(event(10))).toEqual({ ok: true, value: 'applied' });
    expect(reports.report).toMatchObject({ version: 10, reportedAt: new Date('2026-12-18T11:45:00.000Z') });
    expect(await consumer.handle(event(10))).toEqual({ ok: true, value: 'duplicate' });
    expect(await consumer.handle(event(9))).toEqual({ ok: true, value: 'stale' });
    const other = { ...event(11), eventType: 'ComplaintFiled' } as unknown as Parameters<
      typeof consumer.handle
    >[0];
    expect(await consumer.handle(other)).toEqual({ ok: true, value: 'stale' });
    expect(reports.report?.version).toBe(10);
  });
});

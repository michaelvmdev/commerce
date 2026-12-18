import {
  buildStaffAlert,
  createIntegrationEvent,
  NO_STAFF_ALERT_FINDING,
  parseIntegrationEvent,
  sortStaffAlerts,
  type StaffAlert,
  staffAlertsFor,
  staffAlertsNeedAttention,
  staffAlertsReportedV1,
} from './index';

const meta = { eventId: '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b', occurredAt: '2026-12-18T11:45:00.000Z' };

function alert(overrides: Partial<StaffAlert> = {}): StaffAlert {
  return {
    code: 'returns.pending_approval',
    system: 'ecommerce',
    severity: 'warning',
    permission: 'ecommerce:returns.manage',
    title: '2 devoluciones por aprobar',
    count: 2,
    oldestAt: '2026-12-16T10:00:00.000Z',
    items: [{ id: 'r1', label: 'Devolución #12', at: '2026-12-16T10:00:00.000Z' }],
    ...overrides,
  };
}

describe('avisos al personal', () => {
  it('ordena por gravedad, luego por antigüedad (sin fecha al final) y luego por código', () => {
    const sorted = sortStaffAlerts([
      alert({ code: 'b.info', severity: 'info', oldestAt: '2026-01-01T00:00:00.000Z' }),
      alert({ code: 'b.no_date', oldestAt: null }),
      alert({ code: 'b.newer', oldestAt: '2026-12-17T00:00:00.000Z' }),
      alert({ code: 'a.critical', severity: 'critical', oldestAt: null }),
      alert({ code: 'b.older', oldestAt: '2026-12-10T00:00:00.000Z' }),
      alert({ code: 'a.older', oldestAt: '2026-12-10T00:00:00.000Z' }),
    ]);
    expect(sorted.map((a) => a.code)).toEqual([
      'a.critical',
      'a.older',
      'b.older',
      'b.newer',
      'b.no_date',
      'b.info',
    ]);
  });

  it('filtra por los permisos de quien consulta', () => {
    const alerts = [
      alert(),
      alert({
        code: 'payments.disputes_open',
        permission: 'ecommerce:payments.refund',
        severity: 'critical',
      }),
    ];
    expect(staffAlertsFor(alerts, ['ecommerce:payments.refund']).map((a) => a.code)).toEqual([
      'payments.disputes_open',
    ]);
    expect(staffAlertsFor(alerts, [])).toEqual([]);
  });

  it('solo lo crítico o lo que pide acción merece un correo', () => {
    expect(staffAlertsNeedAttention([alert({ severity: 'info' })])).toBe(false);
    expect(staffAlertsNeedAttention([alert({ severity: 'info' }), alert()])).toBe(true);
    expect(staffAlertsNeedAttention([])).toBe(false);
  });

  it('el evento de la tienda viaja y se valida', () => {
    const event = createIntegrationEvent(staffAlertsReportedV1, meta, {
      reportedAt: meta.occurredAt,
      alerts: [{ ...alert(), system: 'ecommerce' }],
      version: Date.parse(meta.occurredAt),
    });
    const parsed = parseIntegrationEvent(JSON.parse(JSON.stringify(event)));
    expect(parsed.ok).toBe(true);
  });

  it('rechaza avisos ajenos a la tienda o mal formados', () => {
    const base = { reportedAt: meta.occurredAt, version: 1 };
    const parse = (alerts: unknown[]) =>
      staffAlertsReportedV1.safeParse({
        ...meta,
        eventType: 'StaffAlertsReported',
        eventVersion: 1,
        producer: 'ecommerce',
        payload: { ...base, alerts },
      }).success;
    expect(parse([alert()])).toBe(true);
    expect(parse([alert({ permission: 'erp:sales.write' })])).toBe(false);
    expect(parse([alert({ system: 'erp' })])).toBe(false);
    expect(parse([alert({ count: 0 })])).toBe(false);
    expect(parse([alert({ code: 'Sin formato' })])).toBe(false);
  });

  it('arma el aviso desde la regla y lo que encontró la consulta', () => {
    const rule = {
      code: 'returns.to_refund',
      severity: 'warning',
      permission: 'ecommerce:payments.refund',
      scope: 'shared',
      one: 'devolución por reembolsar',
      many: 'devoluciones por reembolsar',
    } as const;
    expect(buildStaffAlert('ecommerce', rule, NO_STAFF_ALERT_FINDING)).toBeNull();
    const at = new Date('2026-12-15T10:00:00Z');
    const built = buildStaffAlert('ecommerce', rule, {
      count: 6,
      oldestAt: at,
      items: Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, label: `#${i}`, at: i === 0 ? at : null })),
    });
    expect(built).toMatchObject({ title: '6 devoluciones por reembolsar', oldestAt: at.toISOString() });
    expect(built!.items).toHaveLength(5);
    expect(built!.items[0]).toEqual({ id: 'r0', label: '#0', at: at.toISOString() });
    expect(buildStaffAlert('ecommerce', rule, { count: 1, oldestAt: null, items: [] })!.title).toBe(
      '1 devolución por reembolsar',
    );
  });
});

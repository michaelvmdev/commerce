import { type StaffAlert, staffAlertSchema, staffAlertTitle as alertTitle } from '@commerce/contracts';
import {
  ERP_ALERT_RULES,
  formatLimaDate,
  renderStaffDigest,
  storeReportFreshness,
  storeReportMissingAlert,
  toStaffAlert,
} from './staff-alerts';

const rule = ERP_ALERT_RULES.find((r) => r.code === 'complaints.overdue')!;

describe('reglas de avisos del ERP', () => {
  it('todas tienen código, permiso del ERP y títulos válidos y no se repiten', () => {
    const codes = ERP_ALERT_RULES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const r of ERP_ALERT_RULES) {
      const alert = toStaffAlert(r, { count: 2, oldestAt: null, items: [] });
      expect(staffAlertSchema.safeParse(alert).success).toBe(true);
      expect(r.permission.startsWith('erp:')).toBe(true);
    }
  });

  it('el título lleva la cantidad en singular o plural', () => {
    expect(alertTitle(rule, 1)).toBe('1 hoja de reclamación vencida sin responder');
    expect(alertTitle(rule, 3)).toBe('3 hojas de reclamación vencidas sin responder');
  });

  it('sin casos no hay aviso; con casos, corta los ejemplos a 5 y las etiquetas a 200', () => {
    expect(toStaffAlert(rule, { count: 0, oldestAt: null, items: [] })).toBeNull();
    const at = new Date('2026-12-10T05:00:00Z');
    const alert = toStaffAlert(rule, {
      count: 7,
      oldestAt: at,
      items: Array.from({ length: 7 }, (_, i) => ({
        id: `c${i}`,
        label: 'x'.repeat(250),
        at: i === 0 ? at : null,
      })),
    })!;
    expect(alert).toMatchObject({
      code: 'complaints.overdue',
      system: 'erp',
      severity: 'critical',
      permission: 'erp:complaints.manage',
      count: 7,
      oldestAt: '2026-12-10T05:00:00.000Z',
    });
    expect(alert.items).toHaveLength(5);
    expect(alert.items[0]).toEqual({ id: 'c0', label: 'x'.repeat(200), at: '2026-12-10T05:00:00.000Z' });
    expect(alert.items[1]!.at).toBeNull();
  });
});

describe('foto de la tienda', () => {
  const now = new Date('2026-12-18T12:00:00Z');

  it('vale hasta 26 horas', () => {
    expect(storeReportFreshness(null, now)).toBe('missing');
    expect(storeReportFreshness(new Date('2026-12-17T10:00:00Z'), now)).toBe('fresh');
    expect(storeReportFreshness(new Date('2026-12-17T09:59:59Z'), now)).toBe('stale');
  });

  it('sin foto, avisa a los administradores', () => {
    expect(storeReportMissingAlert(null)).toMatchObject({
      code: 'integration.store_report_missing',
      severity: 'critical',
      permission: 'erp:settings.manage',
      title: 'La tienda nunca envió su reporte de avisos',
      oldestAt: null,
    });
    const stale = storeReportMissingAlert(new Date('2026-12-16T11:45:00Z'));
    expect(stale.title).toBe('La tienda no envía su reporte de avisos desde el 16/12/2026');
    expect(staffAlertSchema.safeParse(stale).success).toBe(true);
  });

  it('las fechas se muestran en la de Lima', () => {
    expect(formatLimaDate(new Date('2026-12-02T03:00:00Z'))).toBe('01/12/2026');
  });
});

describe('correo del resumen diario', () => {
  const alerts: StaffAlert[] = [
    {
      code: 'complaints.overdue',
      system: 'erp',
      severity: 'critical',
      permission: 'erp:complaints.manage',
      title: '1 hoja de reclamación vencida sin responder',
      count: 1,
      oldestAt: '2026-12-15T05:00:00.000Z',
      items: [{ id: 'c1', label: '2026-000012 · Ana <Pérez>', at: '2026-12-15T05:00:00.000Z' }],
    },
    {
      code: 'returns.pending_approval',
      system: 'ecommerce',
      severity: 'warning',
      permission: 'ecommerce:returns.manage',
      title: '2 devoluciones por aprobar',
      count: 2,
      oldestAt: null,
      items: [{ id: 'r1', label: 'Devolución #3', at: null }],
    },
    {
      code: 'sales.to_dispatch',
      system: 'erp',
      severity: 'info',
      permission: 'erp:shipping.write',
      title: '4 pedidos por despachar',
      count: 4,
      oldestAt: null,
      items: [],
    },
  ];

  it('asunto con lo que hay que atender y cuerpo agrupado por gravedad', () => {
    const email = renderStaffDigest({
      recipientName: 'Lucía',
      date: '2026-12-18',
      alerts,
      inboxUrl: 'http://localhost:3003/avisos',
    });
    expect(email.subject).toBe('Avisos del 18/12/2026: 2 por atender (1 crítico)');
    expect(email.text).toContain('Hola, Lucía:');
    expect(email.text).toContain(
      'CRÍTICO\n• 1 hoja de reclamación vencida sin responder (ERP) — el más antiguo: 15/12/2026',
    );
    expect(email.text).toContain('    - 2026-000012 · Ana <Pérez> · 15/12/2026');
    expect(email.text).toContain('POR ATENDER\n• 2 devoluciones por aprobar (Tienda)\n    - Devolución #3');
    expect(email.text).toContain('PARA TU INFORMACIÓN\n• 4 pedidos por despachar (ERP)');
    expect(email.text).toContain('Ver la bandeja de avisos: http://localhost:3003/avisos');
    expect(email.html).toContain('Ana &lt;Pérez&gt;');
    expect(email.html).not.toContain('<Pérez>');
  });

  it('en plural cuando hay varios críticos y sin paréntesis si no hay ninguno', () => {
    const critical = alerts[0]!;
    const twoCritical = renderStaffDigest({
      recipientName: 'X',
      date: '2026-12-18',
      alerts: [critical, { ...critical, code: 'billing.rejected' }],
      inboxUrl: 'u',
    });
    expect(twoCritical.subject).toBe('Avisos del 18/12/2026: 2 por atender (2 críticos)');
    const none = renderStaffDigest({
      recipientName: 'X',
      date: '2026-12-18',
      alerts: [alerts[1]!],
      inboxUrl: 'u',
    });
    expect(none.subject).toBe('Avisos del 18/12/2026: 1 por atender');
  });
});

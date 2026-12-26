import {
  buildStaffAlert,
  NO_STAFF_ALERT_FINDING,
  type StaffAlert,
  type StaffAlertFinding,
  type StaffAlertItem,
  type StaffAlertRule,
  type StaffAlertSeverity,
} from '@commerce/contracts';

/**
 * Avisos al personal del ERP (ADR 0005): cada regla es una consulta sobre el estado actual, así la
 * bandeja nunca queda desfasada. `shared` = lo mismo para todos los que tienen el permiso;
 * `personal` = depende de quién consulta (las aprobaciones que le tocan por sus roles).
 */
export type { StaffAlertRule };
export type AlertFinding = StaffAlertFinding;
export const NO_FINDING = NO_STAFF_ALERT_FINDING;

export const ERP_ALERT_RULES = [
  {
    code: 'approvals.to_decide',
    severity: 'warning',
    permission: 'erp:approvals.decide',
    scope: 'personal',
    one: 'aprobación por decidir',
    many: 'aprobaciones por decidir',
  },
  {
    code: 'complaints.overdue',
    severity: 'critical',
    permission: 'erp:complaints.manage',
    scope: 'shared',
    one: 'hoja de reclamación vencida sin responder',
    many: 'hojas de reclamación vencidas sin responder',
  },
  {
    code: 'complaints.due_soon',
    severity: 'warning',
    permission: 'erp:complaints.manage',
    scope: 'shared',
    one: 'hoja de reclamación por vencer (3 días o menos)',
    many: 'hojas de reclamación por vencer (3 días o menos)',
  },
  {
    code: 'complaints.unassigned',
    severity: 'info',
    permission: 'erp:complaints.manage',
    scope: 'shared',
    one: 'hoja de reclamación sin responsable',
    many: 'hojas de reclamación sin responsable',
  },
  {
    code: 'sales.awaiting_stock',
    severity: 'critical',
    permission: 'erp:sales.write',
    scope: 'shared',
    one: 'pedido pagado sin stock asignado',
    many: 'pedidos pagados sin stock asignado',
  },
  {
    code: 'sales.to_dispatch',
    severity: 'info',
    permission: 'erp:shipping.write',
    scope: 'shared',
    one: 'pedido por despachar',
    many: 'pedidos por despachar',
  },
  {
    code: 'shipments.late',
    severity: 'warning',
    permission: 'erp:shipping.write',
    scope: 'shared',
    one: 'despacho con la entrega atrasada',
    many: 'despachos con la entrega atrasada',
  },
  {
    code: 'billing.rejected',
    severity: 'critical',
    permission: 'erp:billing.issue',
    scope: 'shared',
    one: 'comprobante rechazado por SUNAT',
    many: 'comprobantes rechazados por SUNAT',
  },
  {
    code: 'billing.not_accepted',
    severity: 'critical',
    permission: 'erp:billing.issue',
    scope: 'shared',
    one: 'comprobante sin aceptar hace más de 24 h',
    many: 'comprobantes sin aceptar hace más de 24 h',
  },
  {
    code: 'returns.awaiting_inspection',
    severity: 'info',
    permission: 'erp:returns.inspect',
    scope: 'shared',
    one: 'devolución por recibir e inspeccionar',
    many: 'devoluciones por recibir e inspeccionar',
  },
  {
    code: 'receivables.settlement_exceptions',
    severity: 'warning',
    permission: 'erp:treasury.reconcile',
    scope: 'shared',
    one: 'liquidación de Culqi con filas sin cruzar',
    many: 'liquidaciones de Culqi con filas sin cruzar',
  },
  {
    code: 'receivables.closing_exceptions',
    severity: 'warning',
    permission: 'erp:treasury.reconcile',
    scope: 'shared',
    one: 'cierre diario de ventas con excepciones',
    many: 'cierres diarios de ventas con excepciones',
  },
  {
    code: 'receivables.customer_overdue',
    severity: 'warning',
    permission: 'erp:receivables.collect',
    scope: 'shared',
    one: 'factura de cliente B2B vencida',
    many: 'facturas de clientes B2B vencidas',
  },
  {
    code: 'receivables.unidentified_receipts',
    severity: 'info',
    permission: 'erp:receivables.collect',
    scope: 'shared',
    one: 'cobro por identificar',
    many: 'cobros por identificar',
  },
  {
    code: 'inventory.low_stock',
    severity: 'info',
    permission: 'erp:inventory.read',
    scope: 'shared',
    one: 'variante con poco stock online',
    many: 'variantes con poco stock online',
  },
  {
    code: 'payables.detractions_overdue',
    severity: 'critical',
    permission: 'erp:payables.read',
    scope: 'shared',
    one: 'detracción vencida sin depositar (multa y crédito fiscal en riesgo)',
    many: 'detracciones vencidas sin depositar (multa y crédito fiscal en riesgo)',
  },
  {
    code: 'payables.detractions_due_soon',
    severity: 'warning',
    permission: 'erp:payables.read',
    scope: 'shared',
    one: 'detracción por depositar en los próximos 3 días',
    many: 'detracciones por depositar en los próximos 3 días',
  },
  {
    code: 'payables.conformity_deadline',
    severity: 'warning',
    permission: 'erp:payables.write',
    scope: 'shared',
    one: 'factura negociable con diferencias cuyo plazo de disconformidad vence en 2 días',
    many: 'facturas negociables con diferencias cuyo plazo de disconformidad vence en 2 días',
  },
  {
    code: 'treasury.batches_to_execute',
    severity: 'info',
    permission: 'erp:treasury.prepare_payments',
    scope: 'shared',
    one: 'lote de pagos aprobado por ejecutar en el banco',
    many: 'lotes de pagos aprobados por ejecutar en el banco',
  },
  {
    code: 'treasury.unreconciled_lines',
    severity: 'warning',
    permission: 'erp:treasury.reconcile',
    scope: 'shared',
    one: 'movimiento del banco sin conciliar',
    many: 'movimientos del banco sin conciliar',
  },
  {
    code: 'accounting.posting_issues',
    severity: 'warning',
    permission: 'erp:accounting.post',
    scope: 'shared',
    one: 'documento que no se pudo contabilizar',
    many: 'documentos que no se pudieron contabilizar',
  },
  {
    code: 'pos.pending_steps',
    severity: 'warning',
    permission: 'erp:pos.manage',
    scope: 'shared',
    one: 'venta o devolución de caja con pasos pendientes',
    many: 'ventas o devoluciones de caja con pasos pendientes',
  },
  {
    code: 'customs.pending_liquidation',
    severity: 'warning',
    permission: 'erp:customs.manage',
    scope: 'shared',
    one: 'expediente de importación recibido con gastos sin liquidar',
    many: 'expedientes de importación recibidos con gastos sin liquidar',
  },
  {
    code: 'integration.outbox_parked',
    severity: 'critical',
    permission: 'erp:settings.manage',
    scope: 'shared',
    one: 'evento a la tienda estacionado (no se entregó)',
    many: 'eventos a la tienda estacionados (no se entregaron)',
  },
] as const satisfies readonly StaffAlertRule[];

export type ErpAlertCode = (typeof ERP_ALERT_RULES)[number]['code'];

/** Arma el aviso del ERP (null si no hay nada que avisar). */
export function toStaffAlert(rule: StaffAlertRule, finding: AlertFinding): StaffAlert | null {
  return buildStaffAlert('erp', rule, finding);
}

// ─── Foto de la tienda ───────────────────────────────────────────────────────

/** La tienda la envía cada mañana; pasado este tiempo, sus avisos ya no se mandan. */
export const STORE_REPORT_MAX_AGE_HOURS = 26;

export type StoreReportFreshness = 'fresh' | 'stale' | 'missing';

export function storeReportFreshness(reportedAt: Date | null, now: Date): StoreReportFreshness {
  if (reportedAt === null) return 'missing';
  return now.getTime() - reportedAt.getTime() <= STORE_REPORT_MAX_AGE_HOURS * 3_600_000 ? 'fresh' : 'stale';
}

/** Para los administradores: la tienda no reportó (Cron caído, relay detenido o secreto distinto). */
export function storeReportMissingAlert(reportedAt: Date | null): StaffAlert {
  return {
    code: 'integration.store_report_missing',
    system: 'erp',
    severity: 'critical',
    permission: 'erp:settings.manage',
    title:
      reportedAt === null
        ? 'La tienda nunca envió su reporte de avisos'
        : `La tienda no envía su reporte de avisos desde el ${formatLimaDate(reportedAt)}`,
    count: 1,
    oldestAt: reportedAt?.toISOString() ?? null,
    items: [],
  };
}

// ─── Resumen diario por correo ───────────────────────────────────────────────

export interface DigestEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const SEVERITY_HEADINGS: Record<StaffAlertSeverity, string> = {
  critical: 'Crítico',
  warning: 'Por atender',
  info: 'Para tu información',
};

const SYSTEM_LABELS: Record<StaffAlert['system'], string> = { erp: 'ERP', ecommerce: 'Tienda' };

/**
 * Correo con los avisos de una persona, agrupados por gravedad (ya vienen ordenados). `date` es el
 * día de Lima del resumen (`2026-12-18`).
 */
export function renderStaffDigest(input: {
  readonly recipientName: string;
  readonly date: string;
  readonly alerts: readonly StaffAlert[];
  readonly inboxUrl: string;
}): DigestEmail {
  const day = formatIsoDate(input.date);
  const actionable = input.alerts.filter((alert) => alert.severity !== 'info').length;
  const critical = input.alerts.filter((alert) => alert.severity === 'critical').length;
  const subject =
    `Avisos del ${day}: ${actionable} por atender` +
    (critical > 0 ? ` (${critical} ${critical === 1 ? 'crítico' : 'críticos'})` : '');

  const groups = (['critical', 'warning', 'info'] as const)
    .map((severity) => ({ severity, alerts: input.alerts.filter((alert) => alert.severity === severity) }))
    .filter((group) => group.alerts.length > 0);

  const text = [
    `Hola, ${input.recipientName}:`,
    '',
    `Esto necesita atención hoy (${day}).`,
    ...groups.flatMap((group) => [
      '',
      SEVERITY_HEADINGS[group.severity].toUpperCase(),
      ...group.alerts.flatMap((alert) => [
        `• ${alertLine(alert)}`,
        ...alert.items.map((item) => `    - ${itemLine(item)}`),
      ]),
    ]),
    '',
    `Ver la bandeja de avisos: ${input.inboxUrl}`,
    '',
    'Recibes este correo porque tus roles pueden atender estos avisos.',
  ].join('\n');

  const html = [
    '<!doctype html><html lang="es"><body style="font-family:Arial,sans-serif;color:#1f2937">',
    `<p>Hola, ${escapeHtml(input.recipientName)}:</p>`,
    `<p>Esto necesita atención hoy (${day}).</p>`,
    ...groups.flatMap((group) => [
      `<h3 style="margin:16px 0 4px">${SEVERITY_HEADINGS[group.severity]}</h3><ul>`,
      ...group.alerts.map(
        (alert) =>
          `<li>${escapeHtml(alertLine(alert))}` +
          (alert.items.length === 0
            ? ''
            : `<ul>${alert.items.map((item) => `<li>${escapeHtml(itemLine(item))}</li>`).join('')}</ul>`) +
          '</li>',
      ),
      '</ul>',
    ]),
    `<p><a href="${escapeHtml(input.inboxUrl)}">Ver la bandeja de avisos</a></p>`,
    '<p style="color:#6b7280;font-size:12px">Recibes este correo porque tus roles pueden atender estos avisos.</p>',
    '</body></html>',
  ].join('');

  return { subject, text, html };
}

function alertLine(alert: StaffAlert): string {
  const since =
    alert.oldestAt === null ? '' : ` — el más antiguo: ${formatLimaDate(new Date(alert.oldestAt))}`;
  return `${alert.title} (${SYSTEM_LABELS[alert.system]})${since}`;
}

function itemLine(item: StaffAlertItem): string {
  return item.at === null ? item.label : `${item.label} · ${formatLimaDate(new Date(item.at))}`;
}

const LIMA_DATE = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** dd/mm/aaaa en la fecha de Lima. */
export function formatLimaDate(instant: Date): string {
  return LIMA_DATE.format(instant);
}

function formatIsoDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

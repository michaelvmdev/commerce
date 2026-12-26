import {
  buildStaffAlert,
  type StaffAlert,
  type StaffAlertFinding,
  type StaffAlertRule,
} from '@commerce/contracts';

/**
 * Avisos al personal de la tienda (ADR 0005): cada regla es una consulta sobre el estado actual.
 * La bandeja del backoffice los pide en vivo; cada mañana la foto completa va al ERP
 * (`StaffAlertsReported`), que arma el resumen por correo de cada persona. Las hojas de
 * reclamación se avisan desde el ERP (allí está su gestión con responsable).
 */
export const ECOMMERCE_ALERT_RULES = [
  {
    code: 'data_requests.overdue',
    severity: 'critical',
    permission: 'ecommerce:customers.data_requests',
    scope: 'shared',
    one: 'solicitud ARCO vencida sin atender',
    many: 'solicitudes ARCO vencidas sin atender',
  },
  {
    code: 'data_requests.due_soon',
    severity: 'warning',
    permission: 'ecommerce:customers.data_requests',
    scope: 'shared',
    one: 'solicitud ARCO por vencer (3 días o menos)',
    many: 'solicitudes ARCO por vencer (3 días o menos)',
  },
  {
    code: 'returns.pending_approval',
    severity: 'warning',
    permission: 'ecommerce:returns.manage',
    scope: 'shared',
    one: 'devolución por aprobar',
    many: 'devoluciones por aprobar',
  },
  {
    code: 'reviews.to_moderate',
    severity: 'warning',
    permission: 'ecommerce:reviews.moderate',
    scope: 'shared',
    one: 'reseña por moderar',
    many: 'reseñas por moderar',
  },
  {
    code: 'feedback.follow_ups_open',
    severity: 'warning',
    permission: 'ecommerce:feedback.manage',
    scope: 'shared',
    one: 'cliente insatisfecho por contactar (encuestas)',
    many: 'clientes insatisfechos por contactar (encuestas)',
  },
  {
    code: 'support.first_response_overdue',
    severity: 'critical',
    permission: 'ecommerce:support.manage',
    scope: 'shared',
    one: 'ticket de soporte sin primera respuesta en plazo',
    many: 'tickets de soporte sin primera respuesta en plazo',
  },
  {
    code: 'support.resolution_overdue',
    severity: 'warning',
    permission: 'ecommerce:support.manage',
    scope: 'shared',
    one: 'ticket de soporte con la resolución vencida',
    many: 'tickets de soporte con la resolución vencida',
  },
  {
    code: 'support.unassigned',
    severity: 'info',
    permission: 'ecommerce:support.manage',
    scope: 'shared',
    one: 'ticket de soporte abierto sin responsable',
    many: 'tickets de soporte abiertos sin responsable',
  },
  {
    code: 'questions.to_handle',
    severity: 'warning',
    permission: 'ecommerce:reviews.moderate',
    scope: 'shared',
    one: 'pregunta de producto por atender',
    many: 'preguntas de producto por atender',
  },
  {
    code: 'returns.to_refund',
    severity: 'warning',
    permission: 'ecommerce:payments.refund',
    scope: 'shared',
    one: 'devolución inspeccionada por reembolsar',
    many: 'devoluciones inspeccionadas por reembolsar',
  },
  {
    code: 'payments.disputes_open',
    severity: 'critical',
    permission: 'ecommerce:payments.refund',
    scope: 'shared',
    one: 'contracargo por defender',
    many: 'contracargos por defender',
  },
  {
    code: 'payments.refunds_unresolved',
    severity: 'warning',
    permission: 'ecommerce:payments.refund',
    scope: 'shared',
    one: 'reembolso sin confirmar o fallido',
    many: 'reembolsos sin confirmar o fallidos',
  },
  {
    code: 'payments.reconciliation_exceptions',
    severity: 'warning',
    permission: 'ecommerce:payments.refund',
    scope: 'shared',
    one: 'conciliación con Culqi con diferencias sin revisar',
    many: 'conciliaciones con Culqi con diferencias sin revisar',
  },
  {
    code: 'notifications.failed',
    severity: 'warning',
    permission: 'ecommerce:notifications.manage',
    scope: 'shared',
    one: 'correo a clientes que no se pudo enviar (7 días)',
    many: 'correos a clientes que no se pudieron enviar (7 días)',
  },
  {
    code: 'integration.outbox_parked',
    severity: 'critical',
    permission: 'ecommerce:integration.monitor',
    scope: 'shared',
    one: 'evento al ERP estacionado (no se entregó)',
    many: 'eventos al ERP estacionados (no se entregaron)',
  },
] as const satisfies readonly StaffAlertRule[];

export type EcommerceAlertCode = (typeof ECOMMERCE_ALERT_RULES)[number]['code'];

/** Arma el aviso de la tienda (null si no hay nada que avisar). */
export function toStaffAlert(rule: StaffAlertRule, finding: StaffAlertFinding): StaffAlert | null {
  return buildStaffAlert('ecommerce', rule, finding);
}

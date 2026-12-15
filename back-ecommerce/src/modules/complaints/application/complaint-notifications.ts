import { formatLimaDate, formatLimaDateTime, formatSoles } from '../../../shared/application/formatting';
import { type NotificationRequest } from '../../../shared/application/notifications';
import { type ComplaintProps, RESPONSE_BUSINESS_DAYS } from '../domain/complaint';
import { type ProviderIdentity } from './ports';

/**
 * Comunicaciones del Libro de Reclamaciones por el módulo `notifications`: la **constancia**
 * (`complaint_acknowledgment`, con la copia completa de la hoja) y la **respuesta**
 * (`complaint_response`). Aquí se arman las variables; el texto vive en la plantilla.
 */

const KIND_LABEL = { claim: 'reclamo', grievance: 'queja' } as const;
const DOCUMENT_LABEL = { dni: 'DNI', ce: 'CE', ruc: 'RUC', passport: 'Pasaporte' } as const;

/** Nota de la hoja de reclamación (Reglamento del Libro de Reclamaciones). */
export const COMPLAINT_LEGAL_NOTES = [
  'La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es requisito previo para interponer una denuncia ante el INDECOPI.',
  `El proveedor debe dar respuesta al reclamo en un plazo no mayor a ${RESPONSE_BUSINESS_DAYS} días hábiles improrrogables.`,
];

export type ComplaintEmailKind = 'acknowledgment' | 'response';

/** Origen que queda en el registro de envíos (el evento `NotificationSentLater` lo devuelve). */
export const COMPLAINT_SOURCE: Record<ComplaintEmailKind, string> = {
  acknowledgment: 'complaint.acknowledgment',
  response: 'complaint.response',
};

export function complaintNotification(
  what: ComplaintEmailKind,
  complaint: ComplaintProps,
  provider: ProviderIdentity | null,
  idempotencyKey: string,
): NotificationRequest {
  return {
    template: what === 'acknowledgment' ? 'complaint_acknowledgment' : 'complaint_response',
    to: complaint.sheet.consumer.email,
    idempotencyKey,
    source: { type: COMPLAINT_SOURCE[what], id: complaint.id },
    variables:
      what === 'acknowledgment'
        ? acknowledgmentVariables(complaint, provider)
        : responseVariables(complaint, provider),
  };
}

export function acknowledgmentVariables(
  complaint: ComplaintProps,
  provider: ProviderIdentity | null,
): Record<string, unknown> {
  const { sheet } = complaint;
  const rows: [string, string][] = [
    ['Hoja de reclamación N.°', complaint.code],
    ['Fecha', formatLimaDateTime(complaint.filedAt)],
    ['Proveedor', provider === null ? '—' : `${provider.legalName} (RUC ${provider.ruc})`],
    ['Domicilio del proveedor', provider?.fiscalAddress ?? '—'],
    ['Tipo', sheet.kind === 'claim' ? 'Reclamo (producto o servicio)' : 'Queja (atención al público)'],
    ['Consumidor', sheet.consumer.name],
    ['Documento', `${DOCUMENT_LABEL[sheet.consumer.documentType]} ${sheet.consumer.documentNumber}`],
    ['Domicilio', sheet.consumer.address],
    ['Teléfono', sheet.consumer.phone ?? '—'],
    ['Correo', sheet.consumer.email],
    ...(sheet.consumer.isMinor
      ? ([['Padre, madre o apoderado', sheet.consumer.guardianName ?? '—']] as [string, string][])
      : []),
    [
      'Bien contratado',
      `${sheet.good.type === 'product' ? 'Producto' : 'Servicio'}: ${sheet.good.description}`,
    ],
    [
      'Monto reclamado',
      sheet.good.amountClaimedCents === null ? '—' : formatSoles(sheet.good.amountClaimedCents),
    ],
    ['N.° de pedido', sheet.good.orderNumber ?? '—'],
    ['Detalle', sheet.detail],
    ['Pedido del consumidor', sheet.consumerRequest],
    ['Respuesta por', sheet.responseChannel === 'email' ? 'Correo electrónico' : 'Domicilio'],
  ];
  return {
    name: sheet.consumer.name,
    kind: KIND_LABEL[sheet.kind],
    code: complaint.code,
    dueOn: formatLimaDate(complaint.dueOn),
    rows: rows.map(([label, value]) => ({ label, value })),
    legalNotes: COMPLAINT_LEGAL_NOTES,
  };
}

export function responseVariables(
  complaint: ComplaintProps,
  provider: ProviderIdentity | null,
): Record<string, unknown> {
  return {
    name: complaint.sheet.consumer.name,
    kind: KIND_LABEL[complaint.sheet.kind],
    code: complaint.code,
    filedOn: formatLimaDate(complaint.filedAt),
    response: complaint.response ?? '',
    answeredAt: complaint.respondedAt === null ? null : formatLimaDateTime(complaint.respondedAt),
    provider: provider === null ? null : `${provider.legalName} (RUC ${provider.ruc})`,
  };
}

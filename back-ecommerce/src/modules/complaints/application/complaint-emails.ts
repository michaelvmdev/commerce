import { type IsoDate } from '@commerce/peru';

import { type EmailMessage } from '../../../shared/application/email';
import { type ComplaintProps, RESPONSE_BUSINESS_DAYS } from '../domain/complaint';
import { type ProviderIdentity } from './ports';

/**
 * Correos del Libro de Reclamaciones (es-PE): la **constancia** con la copia de la hoja (al
 * registrarla) y la **respuesta**. Plantillas mínimas hasta el módulo `notifications` (doc 09).
 */

const KIND_LABEL = { claim: 'reclamo', grievance: 'queja' } as const;
const DOCUMENT_LABEL = { dni: 'DNI', ce: 'CE', ruc: 'RUC', passport: 'Pasaporte' } as const;

/** Nota de la hoja de reclamación (Reglamento del Libro de Reclamaciones). */
export const COMPLAINT_LEGAL_NOTES = [
  'La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es requisito previo para interponer una denuncia ante el INDECOPI.',
  `El proveedor debe dar respuesta al reclamo en un plazo no mayor a ${RESPONSE_BUSINESS_DAYS} días hábiles improrrogables.`,
];

export function acknowledgmentEmail(
  complaint: ComplaintProps,
  provider: ProviderIdentity | null,
): EmailMessage {
  const { sheet } = complaint;
  const kind = KIND_LABEL[sheet.kind];
  const rows: [string, string][] = [
    ['Hoja de reclamación N.°', complaint.code],
    ['Fecha', limaDateTime(complaint.filedAt)],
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
  const intro = `Hola ${sheet.consumer.name}, registramos tu ${kind} con el número ${complaint.code}. Te responderemos a más tardar el ${formatDate(complaint.dueOn)}.`;
  return {
    to: sheet.consumer.email,
    subject: `Constancia de tu ${kind} N.° ${complaint.code}`,
    text: [
      intro,
      '',
      ...rows.map(([label, value]) => `${label}: ${value}`),
      '',
      ...COMPLAINT_LEGAL_NOTES,
    ].join('\n'),
    html: layout(`<p>${escapeHtml(intro)}</p>
<table cellpadding="4" style="border-collapse:collapse">
${rows.map(([label, value]) => `<tr><th align="left" valign="top">${escapeHtml(label)}</th><td>${multiline(value)}</td></tr>`).join('\n')}
</table>
${COMPLAINT_LEGAL_NOTES.map((note) => `<p style="font-size:12px;color:#555">${escapeHtml(note)}</p>`).join('\n')}`),
  };
}

export function responseEmail(complaint: ComplaintProps, provider: ProviderIdentity | null): EmailMessage {
  const { sheet } = complaint;
  const kind = KIND_LABEL[sheet.kind];
  const intro = `Hola ${sheet.consumer.name}, esta es nuestra respuesta a tu ${kind} N.° ${complaint.code}, registrado el ${formatDate(complaint.filedAt)}.`;
  const answeredOn =
    complaint.respondedAt === null ? '' : `Fecha de respuesta: ${limaDateTime(complaint.respondedAt)}`;
  const signature = provider === null ? '' : `${provider.legalName} (RUC ${provider.ruc})`;
  return {
    to: sheet.consumer.email,
    subject: `Respuesta a tu ${kind} N.° ${complaint.code}`,
    text: [
      intro,
      '',
      complaint.response ?? '',
      '',
      ...[answeredOn, signature].filter((line) => line !== ''),
    ].join('\n'),
    html: layout(`<p>${escapeHtml(intro)}</p>
<p>${multiline(complaint.response ?? '')}</p>
${answeredOn === '' ? '' : `<p>${escapeHtml(answeredOn)}</p>`}
${signature === '' ? '' : `<p>${escapeHtml(signature)}</p>`}`),
  };
}

/** «07/01/2027» a partir de una fecha calendario o un instante (en Lima). */
function formatDate(value: IsoDate | Date): string {
  const iso = typeof value === 'string' ? value : limaIso(value).slice(0, 10);
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

function limaDateTime(instant: Date): string {
  return `${formatDate(instant)} ${limaIso(instant).slice(11, 16)} (hora de Lima)`;
}

function limaIso(instant: Date): string {
  return new Date(instant.getTime() - 5 * 3_600_000).toISOString();
}

function formatSoles(cents: number): string {
  const soles = Math.floor(cents / 100).toLocaleString('en-US');
  return `S/ ${soles}.${String(cents % 100).padStart(2, '0')}`;
}

function layout(body: string): string {
  return `<!doctype html><html lang="es-PE"><body style="font-family:Arial,sans-serif;line-height:1.5">${body}</body></html>`;
}

function multiline(value: string): string {
  return escapeHtml(value).replaceAll('\n', '<br>');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

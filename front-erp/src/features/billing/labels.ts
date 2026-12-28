import type { LabelMap } from '@/lib/labels';

/** Estado del comprobante electrónico ante SUNAT (vía el PSE). */
export const BILLING_STATUS: LabelMap = {
  draft: ['Borrador', 'secondary'],
  queued: ['Por enviar', 'secondary'],
  sent: ['Enviado', 'default'],
  accepted: ['Aceptado', 'success'],
  observed: ['Aceptado con observaciones', 'warning'],
  rejected: ['Rechazado', 'destructive'],
  voided: ['Anulado', 'outline'],
};

/** Comprobantes que todavía esperan respuesta de SUNAT: se pueden reintentar. */
export const PENDING_SUNAT = new Set(['queued', 'sent']);

/** Catálogo 09 de SUNAT: motivos de nota de crédito que usa el ERP. */
export const CREDIT_NOTE_REASON: Readonly<Record<string, string>> = {
  '01': 'Anulación de la operación',
  '04': 'Descuento global',
  '06': 'Devolución total',
  '07': 'Devolución por ítem',
};

/** Catálogo 07 de SUNAT (afectación del IGV), en corto. */
export function igvAffectationLabel(code: string): string {
  if (code === '10') return 'Gravado';
  if (code.startsWith('1')) return 'Gravado gratuito';
  if (code === '20') return 'Exonerado';
  if (code.startsWith('2')) return 'Exonerado gratuito';
  if (code === '30') return 'Inafecto';
  if (code.startsWith('3')) return 'Inafecto gratuito';
  if (code === '40') return 'Exportación';
  return code;
}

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

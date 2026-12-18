import { type BuyerData, type ShipTo } from './sales-order';

/**
 * Anonimización por un derecho de **cancelación** del cliente (Ley 29733; `CustomerAnonymized`
 * de la tienda). Se conserva lo fiscal —documento, nombre o razón social y domicilio fiscal del
 * comprobante— y el distrito (estadística de ventas); todo lo demás de contacto se reemplaza.
 */

export const ANONYMIZED_NAME = 'Anonimizado';

/** Lo que se reemplaza de la dirección de entrega: destinatario, teléfono y dirección exacta. */
export const ANONYMIZED_SHIP_TO_FIELDS = {
  recipientName: ANONYMIZED_NAME,
  phone: '',
  addressLine1: ANONYMIZED_NAME,
  addressLine2: null,
  reference: null,
} as const satisfies Partial<ShipTo>;

/** Lo que se reemplaza de los datos del comprobante: el contacto y el vínculo con la cuenta. */
export const ANONYMIZED_BUYER_FIELDS = {
  email: '',
  phone: '',
  ecommerceCustomerId: null,
} as const satisfies Partial<BuyerData>;

/** Constancia de entrega sin quién recibió. */
export const ANONYMIZED_DELIVERY_PROOF_FIELDS = { receivedBy: null } as const;

/** Texto que reemplaza la nota de entrega que nombraba a quien recibió («Recibió …»). */
export const ANONYMIZED_DELIVERY_NOTE = 'Entrega registrada (destinatario anonimizado)';

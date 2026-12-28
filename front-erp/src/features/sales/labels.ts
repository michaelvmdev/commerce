import type { LabelMap } from '@/lib/labels';

export const ORDER_STATUS: LabelMap = {
  approved: ['Aprobado', 'secondary'],
  credit_hold: ['Retenido por crédito', 'warning'],
  in_fulfillment: ['En preparación', 'default'],
  partially_shipped: ['Despachado en parte', 'warning'],
  shipped: ['Despachado', 'success'],
  cancelled: ['Anulado', 'outline'],
  rejected: ['Rechazado', 'destructive'],
};

export const CHANNEL: LabelMap = {
  ecommerce: ['Tienda online', 'outline'],
  b2b: ['Venta directa', 'outline'],
  marketplace: ['Marketplace', 'outline'],
  pos: ['Punto de venta', 'outline'],
};

export const SHIPMENT_STATUS: LabelMap = {
  pending: ['Pendiente', 'secondary'],
  picking: ['En picking', 'secondary'],
  packed: ['Embalado', 'secondary'],
  dispatched: ['Despachado', 'default'],
  in_transit: ['En camino', 'default'],
  out_for_delivery: ['En reparto', 'default'],
  delivered: ['Entregado', 'success'],
  delivery_failed: ['Entrega fallida', 'destructive'],
  returned_to_sender: ['Devuelto al remitente', 'warning'],
  cancelled: ['Anulado', 'outline'],
};

/** Despachos que todavía pueden registrar su entrega. */
export const ON_THE_WAY = new Set(['dispatched', 'in_transit', 'out_for_delivery']);

export const RESERVATION_STATUS: LabelMap = {
  soft: ['Reservada', 'secondary'],
  confirmed: ['Confirmada', 'secondary'],
  allocated: ['Asignada', 'success'],
  consumed: ['Despachada', 'outline'],
  released: ['Liberada', 'outline'],
  expired: ['Vencida', 'outline'],
};

export const INVOICE_KIND: LabelMap = {
  boleta: ['Boleta'],
  factura: ['Factura'],
};

export const DOC_TYPE: LabelMap = {
  boleta: ['Boleta'],
  factura: ['Factura'],
  nota_credito: ['Nota de crédito'],
  nota_debito: ['Nota de débito'],
};

export const IDENTITY_DOCUMENT: LabelMap = {
  dni: ['DNI'],
  ce: ['Carné de extranjería'],
  ruc: ['RUC'],
  passport: ['Pasaporte'],
};

/** Estados del pedido en que todavía se puede despachar lo asignado. */
export const DISPATCHABLE = new Set(['approved', 'in_fulfillment', 'partially_shipped']);

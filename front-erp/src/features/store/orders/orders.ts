import type { LabelMap } from '@/lib/labels';

export const STORE_ORDER_STATUS: LabelMap = {
  pending_payment: ['Pendiente de pago', 'warning'],
  confirmed: ['Confirmado', 'default'],
  completed: ['Completado', 'success'],
  cancelled: ['Cancelado', 'outline'],
};

export const PAYMENT_STATUS: LabelMap = {
  pending: ['Pago pendiente', 'secondary'],
  paid: ['Pagado', 'success'],
  partially_refunded: ['Devuelto en parte', 'warning'],
  refunded: ['Devuelto', 'outline'],
  failed: ['Pago fallido', 'destructive'],
  disputed: ['Contracargo', 'destructive'],
};

export const FULFILLMENT_STATUS: LabelMap = {
  unfulfilled: ['Sin preparar', 'secondary'],
  processing: ['En preparación', 'default'],
  on_hold: ['En espera', 'warning'],
  partially_shipped: ['Enviado en parte', 'warning'],
  shipped: ['Enviado', 'default'],
  delivered: ['Entregado', 'success'],
  delivery_failed: ['Entrega fallida', 'destructive'],
  returned_to_sender: ['Devuelto al remitente', 'warning'],
};

export const ACTOR: LabelMap = {
  customer: ['Cliente'],
  staff: ['Personal'],
  system: ['Sistema'],
};

export const ORDER_EVENT: Record<string, string> = {
  'order.placed': 'Pedido creado',
  'order.paid': 'Pago confirmado',
  'order.cancelled': 'Pedido cancelado',
  'order.expired': 'Venció sin pago',
  'order.completed': 'Pedido completado',
  'order.linked_to_account': 'Vinculado a la cuenta del cliente',
  'payment.refunded': 'Devolución de dinero',
  'payment.disputed': 'Contracargo abierto',
  'payment.dispute_won': 'Contracargo ganado',
  'payment.dispute_lost': 'Contracargo perdido',
  'refund.completed': 'Reembolso completado',
  'return.requested': 'Devolución solicitada',
  'fulfillment.shipped': 'Enviado',
  'shipment.dispatched': 'Despachado',
  'shipment.delivered': 'Entregado',
  'invoice.issued': 'Comprobante emitido',
};

export const REDEMPTION_STATUS: LabelMap = {
  reserved: ['Reservado', 'secondary'],
  confirmed: ['Confirmado', 'success'],
  released: ['Liberado', 'outline'],
};

export interface StoreOrderSummary {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly paymentStatus: string;
  readonly fulfillmentStatus: string;
  readonly email: string;
  readonly customerName: string;
  readonly itemCount: number;
  readonly totalCents: number;
  readonly placedAt: string;
}

export interface StoreOrderDetail {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly paymentStatus: string;
  readonly fulfillmentStatus: string;
  readonly currency: string;
  readonly email: string;
  readonly phone: string | null;
  readonly customerName: string;
  readonly customerId: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly sku: string;
    readonly productTitle: string;
    readonly variantTitle: string | null;
    readonly quantity: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCents: number;
    readonly isGift: boolean;
  }[];
  readonly shippingAddress: {
    readonly recipientName: string;
    readonly phone: string;
    readonly department: string;
    readonly province: string;
    readonly district: string;
    readonly addressLine1: string;
    readonly addressLine2: string | null;
    readonly reference: string | null;
  } | null;
  readonly invoice: {
    readonly kind: 'boleta' | 'factura';
    readonly documentType: string;
    readonly documentNumber: string;
    readonly name: string;
    readonly fiscalAddress: string | null;
  };
  readonly shipping: {
    readonly methodName: string;
    readonly finalPriceCents: number;
    readonly estimatedFrom: string | null;
    readonly estimatedTo: string | null;
  } | null;
  readonly totals: {
    readonly itemsSubtotalCents: number;
    readonly itemsDiscountCents: number;
    readonly orderDiscountCents: number;
    readonly shippingCents: number;
    readonly shippingDiscountCents: number;
    readonly taxCents: number;
    readonly totalCents: number;
  };
  readonly redemptions: readonly {
    readonly promotionId: string;
    readonly couponCode: string | null;
    readonly discountCents: number;
    readonly status: string;
  }[];
  readonly customerNote: string | null;
  readonly placedAt: string;
  readonly expiresAt: string | null;
  readonly paidAt: string | null;
  readonly cancelledAt: string | null;
  readonly completedAt: string | null;
  readonly cancelReason: string | null;
  readonly events: readonly {
    readonly type: string;
    readonly toStatus: string | null;
    readonly note: string | null;
    readonly occurredAt: string;
    readonly actorType: string;
    readonly visibleToCustomer: boolean;
  }[];
  readonly version: number;
}

export interface StoreOrderDocument {
  readonly id: string;
  readonly docType: string;
  readonly fullNumber: string;
  readonly issuedAt: string;
  readonly totalCents: number;
  readonly sunatStatus: string;
  readonly pdfUrl: string | null;
  readonly xmlUrl: string | null;
}

export interface StoreOrderShipment {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly carrier: { readonly code: string; readonly name: string } | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
  readonly dispatchedAt: string | null;
  readonly deliveredAt: string | null;
  readonly receivedBy: string | null;
  readonly items: readonly {
    readonly orderLineId: string;
    readonly sku: string;
    readonly quantity: number;
  }[];
}

/** Número que el ERP da al pedido de venta de la tienda. */
export function erpOrderNumber(number: number): string {
  return `WEB-${number}`;
}

import { Inject, Injectable } from '@nestjs/common';

import { formatLimaDate, formatLimaDateTime, formatSoles } from '../../../shared/application/formatting';
import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { type Order, type OrderProps } from '../domain/order';
import { type OrderShipment } from '../domain/order-shipments';

/**
 * Comunicaciones del pedido (doc 09 §3) por el módulo `notifications`: confirmación al pagar
 * (`order_confirmation`), cancelación antes del pago o vencimiento (`order_cancelled`),
 * reembolso (`refund_completed`), despacho (`shipment_dispatched`) y entrega
 * (`order_delivered`). Cada una con clave idempotente por pedido, devolución o despacho: si el
 * mismo hecho se procesa dos veces (respuesta y webhook del mismo cargo), sale un solo correo.
 */

export interface OrderNotificationSettings {
  /** Base de los enlaces a la tienda (`STOREFRONT_URL`). */
  readonly storefrontUrl: string;
}

export const ORDER_NOTIFICATION_SETTINGS = Symbol('OrderNotificationSettings');

const INVOICE_LABEL = { boleta: 'Boleta', factura: 'Factura' } as const;
const DOCUMENT_LABEL = {
  dni: 'DNI',
  ce: 'CE',
  ruc: 'RUC',
  passport: 'Pasaporte',
  other: 'Documento',
} as const;

@Injectable()
export class OrderNotifications {
  constructor(
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(ORDER_NOTIFICATION_SETTINGS) private readonly settings: OrderNotificationSettings,
  ) {}

  async paid(order: Order): Promise<void> {
    const props = order.snapshot();
    await this.notifier.notify({
      template: 'order_confirmation',
      to: props.email,
      customerId: props.customerId,
      idempotencyKey: `order_confirmation:${props.id}`,
      source: { type: 'order.paid', id: props.id },
      variables: orderConfirmationVariables(props, this.settings.storefrontUrl),
    });
  }

  async cancelled(order: Order): Promise<void> {
    const props = order.snapshot();
    const expired = props.events.some((event) => event.type === 'order.expired');
    await this.notifier.notify({
      template: 'order_cancelled',
      to: props.email,
      customerId: props.customerId,
      idempotencyKey: `order_cancelled:${props.id}`,
      source: { type: expired ? 'order.expired' : 'order.cancelled', id: props.id },
      variables: {
        customerName: props.customerName,
        orderNumber: orderNumber(props),
        expired,
        reason: expired ? null : props.cancelReason?.trim() || null,
        storeUrl: this.settings.storefrontUrl,
      },
    });
  }

  async refunded(
    order: Order,
    refund: { readonly id: string; readonly amountCents: number; readonly reason: string | null },
    cancelled: boolean,
  ): Promise<void> {
    const props = order.snapshot();
    await this.notifier.notify({
      template: 'refund_completed',
      to: props.email,
      customerId: props.customerId,
      idempotencyKey: `refund_completed:${refund.id}`,
      source: { type: 'refund.completed', id: refund.id },
      variables: {
        customerName: props.customerName,
        orderNumber: orderNumber(props),
        amount: formatSoles(refund.amountCents),
        cancelled,
        reason: refund.reason?.trim() || null,
      },
    });
  }

  /** El despacho salió del almacén (uno por despacho: un pedido puede salir en partes). */
  async shipped(order: Order, shipment: OrderShipment, partial: boolean): Promise<void> {
    const props = order.snapshot();
    const lines = new Map(props.lines.map((line) => [line.id, line]));
    await this.notifier.notify({
      template: 'shipment_dispatched',
      to: props.email,
      customerId: props.customerId,
      idempotencyKey: `shipment_dispatched:${shipment.id}`,
      source: { type: 'shipment.dispatched', id: shipment.id },
      variables: {
        customerName: props.customerName,
        orderNumber: orderNumber(props),
        partial,
        items: shipment.items.map((item) => {
          const line = lines.get(item.orderLineId);
          return {
            title: line === undefined ? item.sku : lineTitle(line),
            quantity: item.quantity,
          };
        }),
        carrierName: shipment.carrier?.name ?? null,
        trackingNumber: shipment.trackingNumber,
        trackingUrl: shipment.trackingUrl,
        estimatedDelivery: estimatedDelivery(shipment.estimatedFrom, shipment.estimatedTo),
        orderUrl: orderUrl(props, this.settings.storefrontUrl),
      },
    });
  }

  /** El despacho llegó al cliente. */
  async delivered(order: Order, shipment: OrderShipment, partial: boolean): Promise<void> {
    const props = order.snapshot();
    await this.notifier.notify({
      template: 'order_delivered',
      to: props.email,
      customerId: props.customerId,
      idempotencyKey: `order_delivered:${shipment.id}`,
      source: { type: 'shipment.delivered', id: shipment.id },
      variables: {
        customerName: props.customerName,
        orderNumber: orderNumber(props),
        partial,
        deliveredAt: formatLimaDateTime(shipment.deliveredAt ?? shipment.dispatchedAt),
        receivedBy: shipment.receivedBy,
        orderUrl: orderUrl(props, this.settings.storefrontUrl),
      },
    });
  }
}

const orderNumber = (props: OrderProps) => `#${props.number}`;

export function orderConfirmationVariables(
  props: OrderProps,
  storefrontUrl: string,
): Record<string, unknown> {
  const { totals, shippingLine, shippingAddress: address, invoice } = props;
  const discountCents = totals.itemsDiscountCents + totals.orderDiscountCents;
  const shippingCents = totals.shippingCents - totals.shippingDiscountCents;
  const { estimatedFrom: from, estimatedTo: to } = shippingLine;
  return {
    customerName: props.customerName,
    orderNumber: orderNumber(props),
    placedAt: formatLimaDateTime(props.placedAt),
    lines: props.lines.map((line) => ({
      title: lineTitle(line),
      details:
        line.variantTitle ?? line.options.map((option) => `${option.name}: ${option.value}`).join(' · '),
      quantity: line.quantity,
      total: line.totalCents === 0 ? 'Gratis' : formatSoles(line.totalCents),
    })),
    itemsSubtotal: formatSoles(totals.itemsSubtotalCents),
    discount: discountCents > 0 ? formatSoles(discountCents) : null,
    shipping: shippingCents === 0 ? 'Gratis' : formatSoles(shippingCents),
    tax: formatSoles(totals.taxCents),
    total: formatSoles(totals.totalCents),
    shippingMethod: shippingLine.methodName,
    estimatedDelivery: estimatedDelivery(from, to),
    address: [
      address.recipientName,
      [address.addressLine1, address.addressLine2].filter(Boolean).join(', '),
      address.reference === null ? null : `Referencia: ${address.reference}`,
      `${address.district}, ${address.province}, ${address.department}`,
    ]
      .filter((part): part is string => part !== null && part !== '')
      .join('\n'),
    invoice: `${INVOICE_LABEL[invoice.kind]} a nombre de ${invoice.name} (${DOCUMENT_LABEL[invoice.documentType]} ${invoice.documentNumber})`,
    orderUrl: orderUrl(props, storefrontUrl),
  };
}

const lineTitle = (line: OrderProps['lines'][number]) =>
  line.isGift ? `${line.productTitle} (regalo)` : line.productTitle;

/** «el 12/01/2027» o «entre el 12/01/2027 y el 15/01/2027»; null sin fechas. */
function estimatedDelivery(from: string | null, to: string | null): string | null {
  if (from === null || to === null) return null;
  return from === to
    ? `el ${formatLimaDate(from)}`
    : `entre el ${formatLimaDate(from)} y el ${formatLimaDate(to)}`;
}

/** Enlace al pedido en la cuenta del cliente; null para un invitado (no tiene cuenta). */
function orderUrl(props: OrderProps, storefrontUrl: string): string | null {
  if (props.customerId === null) return null;
  return new URL(
    `cuenta/pedidos/${props.id}`,
    storefrontUrl.endsWith('/') ? storefrontUrl : `${storefrontUrl}/`,
  ).toString();
}

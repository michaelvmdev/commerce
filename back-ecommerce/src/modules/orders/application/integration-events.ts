import {
  createIntegrationEvent,
  orderCancelledV1,
  orderPaidV1,
  refundCompletedV1,
} from '@commerce/contracts';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { type Order } from '../domain/order';

/** Datos del cobro que viajan en `OrderPaid` (los toma el ERP para el comprobante y la CxC a Culqi). */
export interface PaidCharge {
  readonly paymentId: string;
  readonly method: 'card' | 'yape';
  readonly chargeId: string;
  readonly amountCents: number;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
  readonly installments: number | null;
  readonly feeCents: number | null;
  readonly paidAt: Date;
}

const message = (
  event: { eventId: string; eventType: string; eventVersion: number; payload: unknown },
  orderId: string,
  occurredAt: Date,
): OutboxMessage => ({
  eventId: event.eventId,
  eventType: event.eventType,
  eventVersion: event.eventVersion,
  aggregateType: 'Order',
  aggregateId: orderId,
  payload: event.payload,
  occurredAt,
});

/** `OrderPaid@1`: el ERP confirma la reserva de stock (y luego emite el comprobante). */
export function orderPaidMessage(order: Order, charge: PaidCharge, eventId: string): OutboxMessage {
  const s = order.snapshot();
  const event = createIntegrationEvent(
    orderPaidV1,
    { eventId, occurredAt: charge.paidAt },
    {
      orderId: s.id,
      orderNumber: s.number,
      placedAt: s.placedAt.toISOString(),
      paidAt: charge.paidAt.toISOString(),
      currency: s.currency,
      customer: { ecommerceCustomerId: s.customerId, name: s.customerName, email: s.email, phone: s.phone },
      invoice: {
        kind: s.invoice.kind,
        documentType: s.invoice.documentType,
        documentNumber: s.invoice.documentNumber,
        name: s.invoice.name,
        fiscalAddress: s.invoice.fiscalAddress,
      },
      shipTo: {
        recipientName: s.shippingAddress.recipientName,
        phone: s.shippingAddress.phone,
        ubigeoCode: s.shippingAddress.ubigeoCode,
        department: s.shippingAddress.department,
        province: s.shippingAddress.province,
        district: s.shippingAddress.district,
        addressLine1: s.shippingAddress.addressLine1,
        addressLine2: s.shippingAddress.addressLine2,
        reference: s.shippingAddress.reference,
      },
      shipping: {
        methodCode: s.shippingLine.methodCode,
        methodName: s.shippingLine.methodName,
        priceCents: s.shippingLine.priceCents,
        discountCents: s.shippingLine.discountCents,
        estimatedFrom: s.shippingLine.estimatedFrom,
        estimatedTo: s.shippingLine.estimatedTo,
      },
      totals: { ...s.totals },
      payment: {
        paymentId: charge.paymentId,
        provider: 'culqi',
        method: charge.method,
        chargeId: charge.chargeId,
        amountCents: charge.amountCents,
        cardBrand: charge.cardBrand,
        cardLast4: charge.cardLast4,
        installments: charge.installments,
        feeCents: charge.feeCents,
      },
      lines: s.lines.map((line) => ({
        orderLineId: line.id,
        variantId: line.variantId,
        sku: line.sku,
        description: (line.variantTitle === null
          ? line.productTitle
          : `${line.productTitle} — ${line.variantTitle}`
        ).slice(0, 250),
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        discountCents: line.discountCents,
        totalCents: line.totalCents,
        taxCategory: line.taxCategory,
        taxCents: line.taxCents,
        isGift: line.isGift,
        referenceUnitPriceCents: line.referenceUnitPriceCents,
      })),
    },
  );
  return message(event, s.id, charge.paidAt);
}

/** `OrderCancelled@1`: el ERP libera el stock reservado. */
export function orderCancelledMessage(order: Order, eventId: string): OutboxMessage | null {
  const s = order.snapshot();
  if (s.status !== 'cancelled' || s.cancelledAt === null) return null;
  const event = createIntegrationEvent(
    orderCancelledV1,
    { eventId, occurredAt: s.cancelledAt },
    {
      orderId: s.id,
      orderNumber: s.number,
      reason: s.cancelReason ?? 'Cancelado',
      cancelledBy: s.cancelledBy ?? 'system',
      cancelledAt: s.cancelledAt.toISOString(),
      wasPaid: s.paidAt !== null,
    },
  );
  return message(event, s.id, s.cancelledAt);
}

/** Reembolso confirmado por Culqi que no viene de una devolución (manual o por cancelación). */
export interface CompletedRefund {
  readonly refundId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly amountCents: number;
  readonly refundedAt: Date;
  /** El mismo cambio cancela el pedido (devolución total antes de preparar). */
  readonly cancelsOrder: boolean;
}

/**
 * `RefundCompleted@1` sin devolución: el ERP baja lo que Culqi debe por el cargo y emite la nota
 * de crédito por el monto, o la anulación con `OrderCancelled` si el reembolso cancela el pedido.
 * Los reembolsos de una devolución los publica `returns` (con ítems, para la nota por ítem).
 */
export function refundCompletedMessage(refund: CompletedRefund, eventId: string): OutboxMessage {
  const event = createIntegrationEvent(
    refundCompletedV1,
    { eventId, occurredAt: refund.refundedAt },
    {
      refundId: refund.refundId,
      returnId: null,
      orderId: refund.orderId,
      orderNumber: refund.orderNumber,
      amountCents: refund.amountCents,
      refundedAt: refund.refundedAt.toISOString(),
      items: [],
      shipping: null,
      cancelsOrder: refund.cancelsOrder,
    },
  );
  return message(event, refund.orderId, refund.refundedAt);
}

import { type Result, type DomainError } from '@commerce/kernel';
import { Order } from '../domain/order';
import { parseIntegrationEvent } from '@commerce/contracts';
import {
  orderCancelledMessage,
  orderPaidMessage,
  type PaidCharge,
  refundCompletedMessage,
} from './integration-events';

const NOW = new Date('2026-12-18T15:00:00Z');
const ORDER = '0193a1b2-c3d4-7e5f-8a6b-0000000c0001';
const VARIANT = '0193a1b2-c3d4-7e5f-8a6b-0000000c0021';

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function order(): Order {
  let n = 0;
  return value(
    Order.place({
      id: ORDER,
      number: 10_001,
      customerId: null,
      cartId: 'cart-1',
      contact: { email: 'ana@example.com', phone: '987654321', name: 'Ana Torres' },
      lines: [
        {
          variantId: VARIANT,
          productId: null,
          sku: 'MUG',
          productTitle: 'Taza',
          variantTitle: null,
          options: [],
          imageUrl: null,
          quantity: 2,
          unitPriceCents: 5_900,
          taxCategory: 'gravado',
          isGift: false,
          discounts: [],
        },
      ],
      promotions: [],
      shipping: {
        methodId: 'm1',
        methodCode: 'standard',
        methodName: 'Estándar',
        zoneCode: 'lima',
        priceCents: 1_000,
        discountCents: 0,
        estimatedFrom: null,
        estimatedTo: null,
      },
      shippingAddress: {
        recipientName: 'Ana Torres',
        phone: '+51987654321',
        ubigeoCode: '150122',
        department: 'LIMA',
        province: 'LIMA',
        district: 'MIRAFLORES',
        addressLine1: 'Av. Larco 123',
        addressLine2: null,
        reference: null,
        latitude: null,
        longitude: null,
      },
      invoice: {
        kind: 'boleta',
        documentType: 'dni',
        documentNumber: '12345678',
        name: 'Ana',
        fiscalAddress: null,
      },
      igvRateBasisPoints: 1_800,
      termsVersionId: null,
      privacyVersionId: null,
      customerNote: null,
      client: { ip: null, userAgent: null },
      now: NOW,
      nextId: () => `0193a1b2-c3d4-7e5f-8a6b-0000000c01${String(++n).padStart(2, '0')}`,
    }),
  );
}

describe('eventos de integración del pedido', () => {
  it('OrderPaid lleva el cobro y las líneas para que el ERP confirme la reserva', () => {
    const paid = order();
    value(paid.markPaid(NOW));
    const charge: PaidCharge = {
      paymentId: '0193a1b2-c3d4-7e5f-8a6b-0000000c0031',
      method: 'card',
      chargeId: 'chr_test_abc',
      amountCents: 12_800,
      cardBrand: 'Visa',
      cardLast4: '1111',
      installments: null,
      feeCents: 420,
      paidAt: NOW,
    };
    const message = orderPaidMessage(paid, charge, '0193a1b2-c3d4-7e5f-8a6b-0000000c0041');
    expect(message).toMatchObject({ eventType: 'OrderPaid', aggregateType: 'Order', aggregateId: ORDER });
    expect(message.payload).toMatchObject({
      orderNumber: 10_001,
      customer: { ecommerceCustomerId: null, email: 'ana@example.com', name: 'Ana Torres' },
      invoice: { kind: 'boleta', documentType: 'dni', documentNumber: '12345678' },
      shipTo: { ubigeoCode: '150122', district: 'MIRAFLORES' },
      shipping: { methodCode: 'standard', priceCents: 1_000 },
      totals: { totalCents: 12_800 },
      lines: [
        {
          variantId: VARIANT,
          sku: 'MUG',
          description: 'Taza',
          quantity: 2,
          unitPriceCents: 5_900,
          totalCents: 11_800,
          taxCategory: 'gravado',
          isGift: false,
        },
      ],
    });
    const withVariant = Order.restore({
      ...paid.snapshot(),
      lines: paid.snapshot().lines.map((line) => ({ ...line, variantTitle: 'Blanca 350 ml' })),
    });
    expect(
      orderPaidMessage(withVariant, charge, '0193a1b2-c3d4-7e5f-8a6b-0000000c0044').payload,
    ).toMatchObject({ lines: [{ description: 'Taza — Blanca 350 ml' }] });
  });

  it('OrderCancelled solo para un pedido cancelado', () => {
    const pending = order();
    expect(orderCancelledMessage(pending, '0193a1b2-c3d4-7e5f-8a6b-0000000c0042')).toBeNull();
    value(pending.expire(new Date(NOW.getTime() + 2 * 3_600_000)));
    const message = orderCancelledMessage(pending, '0193a1b2-c3d4-7e5f-8a6b-0000000c0042');
    expect(message?.payload).toMatchObject({
      orderId: ORDER,
      reason: 'No se recibió el pago a tiempo',
      cancelledBy: 'system',
      wasPaid: false,
    });
  });

  it('RefundCompleted sin devolución: solo el monto, para la cuenta por cobrar y la nota del ERP', () => {
    const message = refundCompletedMessage(
      {
        refundId: '0193a1b2-c3d4-7e5f-8a6b-0000000c0051',
        orderId: ORDER,
        orderNumber: 10_001,
        amountCents: 1_500,
        refundedAt: NOW,
        cancelsOrder: false,
      },
      '0193a1b2-c3d4-7e5f-8a6b-0000000c0052',
    );
    expect(message).toMatchObject({
      eventType: 'RefundCompleted',
      aggregateType: 'Order',
      aggregateId: ORDER,
    });
    const parsed = parseIntegrationEvent({
      eventId: message.eventId,
      eventType: message.eventType,
      eventVersion: message.eventVersion,
      occurredAt: message.occurredAt.toISOString(),
      producer: 'ecommerce',
      payload: message.payload,
    });
    expect(parsed.ok).toBe(true);
    expect(message.payload).toMatchObject({
      returnId: null,
      amountCents: 1_500,
      items: [],
      shipping: null,
      cancelsOrder: false,
    });
  });

  it('OrderCancelled de un pedido antiguo sin motivo ni autor usa valores por defecto', () => {
    const legacy = Order.restore({
      ...order().snapshot(),
      status: 'cancelled',
      cancelledAt: NOW,
      cancelReason: null,
      cancelledBy: null,
    });
    expect(orderCancelledMessage(legacy, '0193a1b2-c3d4-7e5f-8a6b-0000000c0043')?.payload).toMatchObject({
      reason: 'Cancelado',
      cancelledBy: 'system',
    });
  });
});

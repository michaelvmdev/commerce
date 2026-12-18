import { type DomainError, type Result } from '@commerce/kernel';

import { type InvoiceDataInput, validateInvoiceData } from './invoice-data';
import { type CheckoutLine, Order, PAYMENT_WINDOW_MINUTES, type PlaceOrderInput } from './order';
import { returnDeadline, returnWindowClosed } from './order-completion';
import { fulfillmentFromShipments } from './order-shipments';

const NOW = new Date('2026-12-14T15:00:00Z');
const LATER = new Date(NOW.getTime() + PAYMENT_WINDOW_MINUTES * 60_000);

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function code(result: Result<unknown, DomainError>): string | null {
  return result.ok ? null : result.error.code;
}

const boleta: InvoiceDataInput = {
  kind: 'boleta',
  documentType: 'dni',
  documentNumber: '12345678',
  name: '  Ana   Torres ',
  fiscalAddress: 'ignorada',
};

const factura: InvoiceDataInput = {
  kind: 'factura',
  documentType: 'ruc',
  documentNumber: '20100070970',
  name: 'Comercial Andina S.A.C.',
  fiscalAddress: ' Av. Arequipa 123, Lima ',
};

describe('datos del comprobante', () => {
  it('boleta con DNI: normaliza el nombre e ignora el domicilio fiscal', () => {
    expect(value(validateInvoiceData(boleta))).toEqual({
      kind: 'boleta',
      documentType: 'dni',
      documentNumber: '12345678',
      name: 'Ana Torres',
      fiscalAddress: null,
    });
  });

  it('factura con RUC válido y domicilio fiscal', () => {
    expect(value(validateInvoiceData(factura))).toMatchObject({
      kind: 'factura',
      documentNumber: '20100070970',
      fiscalAddress: 'Av. Arequipa 123, Lima',
    });
  });

  it.each([
    [{ ...boleta, kind: 'ticket' }, 'orders.invalid_invoice_kind'],
    [{ ...boleta, documentType: 'other' }, 'orders.invalid_document_type'],
    [{ ...factura, documentType: 'dni', documentNumber: '12345678' }, 'orders.factura_requires_ruc'],
    [
      { ...boleta, documentType: 'ruc', documentNumber: '20100070970' },
      'orders.boleta_requires_person_document',
    ],
    [{ ...boleta, documentNumber: '1234' }, 'dni.invalid_format'],
    [{ ...factura, documentNumber: '20100070971' }, 'ruc.invalid_check_digit'],
    [{ ...boleta, name: '   ' }, 'orders.invalid_invoice_name'],
    [{ ...factura, name: 'x'.repeat(201) }, 'orders.invalid_invoice_name'],
    [{ ...factura, fiscalAddress: null }, 'orders.fiscal_address_required'],
    [{ ...factura, fiscalAddress: 'x'.repeat(251) }, 'orders.fiscal_address_required'],
  ])('rechaza datos inconsistentes (%#)', (input: InvoiceDataInput, expected: string) => {
    const result = validateInvoiceData(input);
    expect(result.ok).toBe(false);
    if (!result.ok && expected.startsWith('orders.')) expect(result.error.code).toBe(expected);
  });
});

const shirt: CheckoutLine = {
  variantId: 'v-shirt',
  productId: 'p-shirt',
  sku: 'SHIRT-M',
  productTitle: 'Polo',
  variantTitle: 'M',
  options: [{ name: 'Talla', value: 'M' }],
  imageUrl: null,
  quantity: 2,
  unitPriceCents: 5_900,
  taxCategory: 'gravado',
  isGift: false,
  discounts: [
    {
      promotionId: 'promo-2x1',
      promotionClass: 'product',
      name: '2x1',
      couponCode: null,
      amountCents: 1_000,
    },
    {
      promotionId: 'promo-10',
      promotionClass: 'order',
      name: '10 %',
      couponCode: 'BIENVENIDA',
      amountCents: 500,
    },
  ],
};

const book: CheckoutLine = {
  ...shirt,
  variantId: 'v-book',
  productId: 'p-book',
  sku: 'BOOK',
  productTitle: 'Libro',
  variantTitle: null,
  options: [],
  quantity: 1,
  unitPriceCents: 4_000,
  taxCategory: 'exonerado',
  discounts: [
    {
      promotionId: 'promo-10',
      promotionClass: 'order',
      name: '10 %',
      couponCode: 'BIENVENIDA',
      amountCents: 300,
    },
  ],
};

function input(overrides: Partial<PlaceOrderInput> = {}): PlaceOrderInput {
  let sequence = 0;
  return {
    id: 'order-1',
    number: 10_001,
    customerId: 'customer-1',
    cartId: 'cart-1',
    contact: { email: ' Ana@Example.com ', phone: '987 654 321', name: 'Ana Torres' },
    lines: [shirt, book],
    promotions: [
      {
        promotionId: 'promo-2x1',
        promotionClass: 'product',
        name: '2x1',
        couponCode: null,
        discountCents: 1_000,
      },
      {
        promotionId: 'promo-10',
        promotionClass: 'order',
        name: '10 %',
        couponCode: 'BIENVENIDA',
        discountCents: 800,
      },
      {
        promotionId: 'promo-ship',
        promotionClass: 'shipping',
        name: 'Envío gratis',
        couponCode: null,
        discountCents: 1_000,
      },
      {
        promotionId: 'promo-zero',
        promotionClass: 'order',
        name: 'Nada',
        couponCode: null,
        discountCents: 0,
      },
    ],
    shipping: {
      methodId: 'method-std',
      methodCode: 'standard',
      methodName: 'Estándar',
      zoneCode: 'lima',
      priceCents: 1_000,
      discountCents: 1_000,
      estimatedFrom: '2026-12-16',
      estimatedTo: '2026-12-17',
    },
    shippingAddress: {
      recipientName: 'Ana Torres',
      phone: '+51987654321',
      ubigeoCode: '150122',
      department: 'Lima',
      province: 'Lima',
      district: 'Miraflores',
      addressLine1: 'Av. Larco 123',
      addressLine2: null,
      reference: 'Frente al parque',
      latitude: null,
      longitude: null,
    },
    invoice: boleta,
    igvRateBasisPoints: 1_800,
    termsVersionId: 'terms-v1',
    privacyVersionId: 'privacy-v1',
    customerNote: '  Tocar el timbre  ',
    client: { ip: '203.0.113.7', userAgent: 'jest' },
    now: NOW,
    nextId: () => `id-${++sequence}`,
    ...overrides,
  };
}

describe('Order.place', () => {
  it('vence según el plazo de pago vigente (política del ERP)', () => {
    const order = value(Order.place(input({ paymentWindowMinutes: 45 })));
    expect(order.expiresAt).toEqual(new Date(NOW.getTime() + 45 * 60_000));
    expect(order.placedAt).toEqual(NOW);
  });

  it('congela líneas, descuentos prorrateados, IGV por línea, envío y canjes', () => {
    const order = value(Order.place(input()));
    const props = order.snapshot();
    expect(props).toMatchObject({
      number: 10_001,
      email: 'ana@example.com',
      phone: '+51987654321',
      status: 'pending_payment',
      paymentStatus: 'pending',
      fulfillmentStatus: 'unfulfilled',
      customerNote: 'Tocar el timbre',
      expiresAt: LATER,
      invoice: { kind: 'boleta', name: 'Ana Torres' },
    });
    const [polo, libro] = props.lines;
    // 11 800 − 1 500 = 10 300 gravado → IGV = 10 300 − round(10 300 / 1,18) = 1 571.
    expect(polo).toMatchObject({
      position: 0,
      lineSubtotalCents: 11_800,
      discountCents: 1_500,
      totalCents: 10_300,
      taxCents: 1_571,
      referenceUnitPriceCents: null,
    });
    expect(polo!.adjustments.map((a) => [a.source, a.amountCents])).toEqual([
      ['line_promotion', 1_000],
      ['order_allocation', 500],
    ]);
    // Exonerado: sin IGV.
    expect(libro).toMatchObject({ totalCents: 3_700, taxCents: 0 });
    expect(order.totals).toEqual({
      itemsSubtotalCents: 15_800,
      itemsDiscountCents: 1_000,
      orderDiscountCents: 800,
      shippingCents: 1_000,
      shippingDiscountCents: 1_000,
      taxCents: 1_571,
      totalCents: 14_000,
    });
    expect(props.adjustments.map((a) => [a.scope, a.promotionId, a.amountCents])).toEqual([
      ['order', 'promo-10', 800],
      ['shipping', 'promo-ship', 1_000],
    ]);
    expect(order.redemptions.map((r) => [r.promotionId, r.couponCode, r.status])).toEqual([
      ['promo-2x1', null, 'reserved'],
      ['promo-10', 'BIENVENIDA', 'reserved'],
      ['promo-ship', null, 'reserved'],
    ]);
    expect(order.pendingEvents()).toEqual([
      expect.objectContaining({ type: 'order.placed', toStatus: 'pending_payment', visibleToCustomer: true }),
    ]);
  });

  it('suma el IGV del envío cobrado y marca los regalos con su valor referencial', () => {
    const order = value(
      Order.place(
        input({
          lines: [{ ...shirt, quantity: 1, discounts: [], isGift: true }],
          promotions: [],
          shipping: { ...input().shipping, discountCents: 0 },
          customerNote: null,
        }),
      ),
    );
    // Polo 5 900 → IGV 900; envío 1 000 → IGV 153.
    expect(order.totals).toMatchObject({ taxCents: 1_053, totalCents: 6_900 });
    expect(order.snapshot().lines[0]).toMatchObject({ isGift: true, referenceUnitPriceCents: 5_900 });
    expect(order.snapshot().customerNote).toBeNull();
    expect(order.snapshot().adjustments).toEqual([]);
  });

  it.each([
    [{ lines: [] }, 'orders.empty'],
    [{ contact: { email: 'no-es-correo', phone: '987654321', name: 'Ana' } }, 'customers.invalid_email'],
    [{ contact: { email: 'ana@example.com', phone: '123', name: 'Ana' } }, 'customers.invalid_phone'],
    [
      { contact: { email: 'ana@example.com', phone: '987654321', name: ' ' } },
      'orders.invalid_customer_name',
    ],
    [{ invoice: { ...boleta, kind: 'x' } }, 'orders.invalid_invoice_kind'],
    [{ customerNote: 'x'.repeat(501) }, 'orders.invalid_note'],
    [{ lines: [{ ...shirt, quantity: 0 }] }, 'orders.invalid_line'],
    [{ lines: [{ ...shirt, unitPriceCents: -1 }] }, 'orders.invalid_line'],
    [{ lines: [{ ...shirt, quantity: 1.5 }] }, 'orders.invalid_line'],
    [
      { lines: [{ ...shirt, discounts: [{ ...shirt.discounts[0]!, amountCents: 20_000 }] }] },
      'orders.invalid_line',
    ],
    [
      { lines: [{ ...shirt, discounts: [{ ...shirt.discounts[0]!, amountCents: -5 }] }] },
      'orders.invalid_line',
    ],
    [{ shipping: { ...input().shipping, discountCents: 2_000 } }, 'orders.invalid_shipping'],
    [{ shipping: { ...input().shipping, priceCents: -1 } }, 'orders.invalid_shipping'],
  ])('rechaza entradas inválidas (%#)', (overrides: Partial<PlaceOrderInput>, expected: string) => {
    expect(code(Order.place(input(overrides)))).toBe(expected);
  });
});

describe('transiciones del pedido', () => {
  const customer = { type: 'customer' as const, id: 'customer-1' };

  it('cancelar un pedido pendiente libera los canjes y queda en el historial', () => {
    const order = value(Order.place(input()));
    expect(order.belongsTo('customer-1')).toBe(true);
    expect(order.belongsTo('otro')).toBe(false);
    value(order.cancel({ actor: customer, reason: ' Me equivoqué de talla ', now: NOW }));
    expect(order.snapshot()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Me equivoqué de talla',
      cancelledBy: 'customer',
      cancelledAt: NOW,
    });
    expect(order.redemptions.every((r) => r.status === 'released')).toBe(true);
    expect(order.pendingEvents().map((e) => [e.type, e.fromStatus, e.toStatus])).toEqual([
      ['order.placed', null, 'pending_payment'],
      ['order.cancelled', 'pending_payment', 'cancelled'],
    ]);
    expect(code(order.cancel({ actor: customer, reason: 'otra vez', now: NOW }))).toBe(
      'orders.cannot_cancel',
    );
  });

  it('exige el motivo de la cancelación', () => {
    const order = value(Order.place(input()));
    expect(code(order.cancel({ actor: customer, reason: '  ', now: NOW }))).toBe(
      'orders.invalid_cancel_reason',
    );
    expect(code(order.cancel({ actor: customer, reason: 'x'.repeat(251), now: NOW }))).toBe(
      'orders.invalid_cancel_reason',
    );
    expect(order.status).toBe('pending_payment');
  });

  it('vence solo cuando pasó el plazo de pago y lo cancela el sistema', () => {
    const order = value(Order.place(input()));
    expect(code(order.expire(new Date(LATER.getTime() - 1)))).toBe('orders.not_expired');
    value(order.expire(LATER));
    expect(order.snapshot()).toMatchObject({ status: 'cancelled', cancelledBy: 'system' });
    expect(order.pendingEvents().at(-1)).toMatchObject({ type: 'order.expired', actor: { type: 'system' } });
    expect(code(order.expire(LATER))).toBe('orders.not_expired');
  });

  it('el pago confirma el pedido y los canjes; ya pagado no se cancela ni se paga otra vez', () => {
    const order = value(Order.place(input()));
    value(order.markPaid(LATER));
    expect(order.snapshot()).toMatchObject({
      status: 'confirmed',
      paymentStatus: 'paid',
      paidAt: LATER,
      expiresAt: null,
    });
    expect(order.expiresAt).toBeNull();
    expect(order.redemptions.every((r) => r.status === 'confirmed')).toBe(true);
    expect(code(order.markPaid(LATER))).toBe('orders.cannot_confirm');
    const cancel = order.cancel({ actor: customer, reason: 'ya no', now: LATER });
    expect(cancel.ok ? null : cancel.error.message).toMatch(/reembolso/);
    expect(code(order.expire(LATER))).toBe('orders.not_expired');
  });

  it('restaura un pedido guardado sin eventos pendientes', () => {
    const placed = value(Order.place(input()));
    const restored = Order.restore({ ...placed.snapshot(), version: 3 });
    expect(restored.pendingEvents()).toEqual([]);
    expect(restored.version).toBe(3);
    expect(restored.number).toBe(10_001);
    expect(restored.customerId).toBe('customer-1');
    expect(restored.cartId).toBe('cart-1');
    value(restored.cancel({ actor: { type: 'staff', id: 'staff-1' }, reason: 'Fraude', now: NOW }));
    expect(restored.pendingEvents()).toEqual([
      expect.objectContaining({ id: 'order-1:1', actor: { type: 'staff', id: 'staff-1' } }),
    ]);
  });
});

describe('Estado de preparación desde los despachos del ERP', () => {
  const lines = [
    { id: 'l1', quantity: 2 },
    { id: 'l2', quantity: 1 },
  ];
  const item = (orderLineId: string, quantity: number) => ({ orderLineId, sku: 'SKU', quantity });

  it('parcial mientras falte algo; enviado al salir todo; entregado cuando llegó todo', () => {
    expect(fulfillmentFromShipments(lines, [])).toBeNull();
    expect(fulfillmentFromShipments(lines, [{ status: 'dispatched', items: [item('l1', 2)] }])).toBe(
      'partially_shipped',
    );
    // Entregado en parte también es parcial.
    expect(fulfillmentFromShipments(lines, [{ status: 'delivered', items: [item('l1', 1)] }])).toBe(
      'partially_shipped',
    );
    const both = [
      { status: 'delivered' as const, items: [item('l1', 2)] },
      { status: 'dispatched' as const, items: [item('l2', 1)] },
    ];
    expect(fulfillmentFromShipments(lines, both)).toBe('shipped');
    expect(
      fulfillmentFromShipments(
        lines,
        both.map((s) => ({ ...s, status: 'delivered' as const })),
      ),
    ).toBe('delivered');
  });

  it('cada cambio queda en el historial visible al cliente; repetir el estado no hace nada', () => {
    const order = value(Order.place(input()));
    value(order.markPaid(LATER));
    expect(order.updateFulfillment('shipped', LATER)).toBe(true);
    expect(order.fulfillmentStatus).toBe('shipped');
    expect(order.updateFulfillment('shipped', LATER)).toBe(false);
    expect(order.pendingEvents().at(-1)).toMatchObject({
      type: 'fulfillment.shipped',
      fromStatus: 'unfulfilled',
      toStatus: 'shipped',
      actor: { type: 'system', id: null },
      visibleToCustomer: true,
      occurredAt: LATER,
    });
  });
});

describe('Cierre del pedido (completed)', () => {
  it('cierra un pedido pagado y entregado, y queda en el historial visible al cliente', () => {
    const order = value(Order.place(input()));
    value(order.markPaid(LATER));
    order.updateFulfillment('delivered', LATER);
    const closedAt = new Date('2027-01-20T12:00:00Z');
    value(order.complete(closedAt));
    expect(order.snapshot()).toMatchObject({ status: 'completed', completedAt: closedAt });
    expect(order.pendingEvents().at(-1)).toMatchObject({
      type: 'order.completed',
      fromStatus: 'confirmed',
      toStatus: 'completed',
      actor: { type: 'system', id: null },
      visibleToCustomer: true,
    });
    expect(code(order.complete(closedAt))).toBe('orders.not_completable');
  });

  it('no cierra lo que no se entregó, lo impago ni un pedido con contracargo abierto', () => {
    const pending = value(Order.place(input()));
    expect(code(pending.complete(LATER))).toBe('orders.not_completable');

    const shipped = value(Order.place(input()));
    value(shipped.markPaid(LATER));
    shipped.updateFulfillment('shipped', LATER);
    expect(code(shipped.complete(LATER))).toBe('orders.not_completable');

    const disputed = value(Order.place(input()));
    value(disputed.markPaid(LATER));
    disputed.updateFulfillment('delivered', LATER);
    value(
      disputed.recordDispute({
        amountCents: 100,
        reason: null,
        actor: { type: 'staff', id: 's' },
        now: LATER,
      }),
    );
    expect(code(disputed.complete(LATER))).toBe('orders.not_completable');
  });

  it('el plazo de devolución vence al terminar el último día en fecha de Lima', () => {
    // Entregado el 31/12 a las 22:00 de Lima (03:00 UTC del 1/1): cuenta desde el 31/12.
    const deliveredAt = new Date('2027-01-01T03:00:00Z');
    expect(returnDeadline(deliveredAt, 30)).toBe('2027-01-30');
    expect(returnWindowClosed(deliveredAt, 30, new Date('2027-01-31T04:59:00Z'))).toBe(false);
    expect(returnWindowClosed(deliveredAt, 30, new Date('2027-01-31T05:00:00Z'))).toBe(true);
  });
});

import { type DomainError, type Result } from '@commerce/kernel';

import { Order, type PlaceOrderInput } from '../../orders/domain/order';
import { ATTEMPT_LOCK_MS, type ChargeDetails, MAX_ATTEMPTS, methodOfSource, Payment } from './payment';

const NOW = new Date('2026-12-14T15:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);

function code(result: Result<unknown, DomainError>): string | null {
  return result.ok ? null : result.error.code;
}

const charge = (overrides: Partial<ChargeDetails> = {}): ChargeDetails => ({
  chargeId: 'chr_test_A1',
  amountCents: 11_800,
  currency: 'PEN',
  cardBrand: 'Visa',
  cardLast4: '1111',
  cardBin: '411111',
  installments: null,
  feeCents: 470,
  amountRefundedCents: 0,
  ...overrides,
});

function opened(): Payment {
  return Payment.open({ id: 'pay-1', orderId: 'order-1', amountCents: 11_800, method: 'card', now: NOW });
}

function attempt(payment: Payment, id: string, now = NOW, key = `key-${id}`) {
  return payment.startAttempt({
    attemptId: id,
    idempotencyKey: key,
    method: 'card',
    ip: '203.0.113.7',
    userAgent: 'jest',
    now,
  });
}

function paid(): Payment {
  const payment = opened();
  attempt(payment, 'a1');
  expect(payment.applyCharge(charge(), 'a1', NOW)).toBe('applied');
  return payment;
}

const staff = { type: 'staff' as const, id: 'staff-1' };

describe('methodOfSource', () => {
  it.each([
    ['tkn_test_0CjjdWhFpEAZlxlz', 'card'],
    ['tkn_live_abc', 'card'],
    ['ype_test_abc', 'yape'],
    ['crd_test_abc', null],
    ['tkn_test_', null],
  ])('%s → %s', (source, expected) => {
    expect(methodOfSource(source)).toBe(expected);
  });
});

describe('Payment: intentos de cobro', () => {
  it('nace pendiente, sin intentos y por el total del pedido', () => {
    const payment = opened();
    expect(payment.snapshot()).toMatchObject({
      status: 'pending',
      stray: false,
      amountCents: 11_800,
      attempts: [],
      version: 0,
    });
    expect(payment.refundableCents()).toBe(0);
  });

  it('un cargo aprobado lo deja pagado con los datos de la tarjeta (sin el número)', () => {
    const payment = paid();
    expect(payment.snapshot()).toMatchObject({
      status: 'paid',
      providerChargeId: 'chr_test_A1',
      cardBrand: 'Visa',
      cardLast4: '1111',
      cardBin: '411111',
      providerFeeCents: 470,
      paidAt: NOW,
      attempts: [{ id: 'a1', status: 'paid', chargeId: 'chr_test_A1', ip: '203.0.113.7' }],
    });
    expect(payment.isPaid).toBe(true);
    expect(payment.refundableCents()).toBe(11_800);
  });

  it('el mismo cargo dos veces no cambia nada; otro cargo o por otro monto es un cargo suelto', () => {
    const payment = paid();
    expect(payment.applyCharge(charge(), null, NOW)).toBe('already_applied');
    expect(payment.applyCharge(charge({ chargeId: 'chr_test_B2' }), null, NOW)).toBe('stray');
    const other = opened();
    attempt(other, 'a1');
    expect(other.applyCharge(charge({ amountCents: 100 }), 'a1', NOW)).toBe('stray');
    expect(other.applyCharge(charge({ currency: 'USD' }), 'a1', NOW)).toBe('stray');
    expect(other.status).toBe('pending');
  });

  it('un intento sin respuesta bloquea otros un momento; luego vence y se puede reintentar', () => {
    const payment = opened();
    expect(code(attempt(payment, 'a1'))).toBeNull();
    payment.markOutcomeUnknown('a1', 'timeout');
    expect(payment.hasAttemptInFlight(at(1_000))).toBe(true);
    expect(code(attempt(payment, 'a2', at(1_000)))).toBe('payments.attempt_in_progress');
    expect(code(attempt(payment, 'a2', at(ATTEMPT_LOCK_MS)))).toBeNull();
    expect(payment.snapshot().attempts.map((a) => [a.id, a.status, a.errorCode])).toEqual([
      ['a1', 'expired', 'gateway_unavailable'],
      ['a2', 'pending', null],
    ]);
  });

  it('no reutiliza claves, no paga dos veces y limita los intentos', () => {
    const payment = opened();
    attempt(payment, 'a1', NOW, 'same-key');
    payment.decline('a1', { chargeId: null, code: 'expired_card', message: 'Tarjeta vencida' }, NOW);
    expect(code(attempt(payment, 'a2', NOW, 'same-key'))).toBe('payments.idempotency_key_used');
    expect(code(attempt(paid(), 'a9'))).toBe('payments.already_paid');

    const many = opened();
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      expect(code(attempt(many, `a${i}`))).toBeNull();
      many.decline(`a${i}`, { chargeId: null, code: 'declined', message: 'no' }, NOW);
    }
    expect(code(attempt(many, 'a-extra'))).toBe('payments.too_many_attempts');
  });

  it('3DS y rechazo quedan en el intento; reintentar limpia el error', () => {
    const payment = opened();
    attempt(payment, 'a1');
    payment.requireAuthentication('a1', 'Autentícate');
    expect(payment.snapshot()).toMatchObject({
      status: 'requires_action',
      attempts: [{ status: 'requires_action', message: 'Autentícate' }],
    });
    attempt(payment, 'a2');
    payment.decline(
      'a2',
      { chargeId: 'chr_test_X', code: 'insufficient_funds', message: 'Sin fondos' },
      at(5),
    );
    expect(payment.snapshot()).toMatchObject({
      status: 'failed',
      failureCode: 'insufficient_funds',
      failureMessage: 'Sin fondos',
      failedAt: at(5),
    });
    expect(payment.snapshot().attempts[1]).toMatchObject({ status: 'failed', chargeId: 'chr_test_X' });
    attempt(payment, 'a3');
    expect(payment.snapshot()).toMatchObject({ status: 'pending', failureCode: null, failureMessage: null });
  });

  it('un rechazo sin intento conocido (webhook) marca el último en curso; nada cambia si ya está pagado', () => {
    const payment = opened();
    attempt(payment, 'a1');
    payment.decline(null, { chargeId: 'chr_test_Z', code: 'fraud', message: 'Fraude' }, NOW);
    expect(payment.snapshot().attempts[0]).toMatchObject({ status: 'failed', chargeId: 'chr_test_Z' });

    const done = paid();
    done.decline('a1', { chargeId: null, code: 'x', message: 'x' }, NOW);
    done.requireAuthentication('a1', null);
    expect(done.status).toBe('paid');
    // Sin intentos no hay a quién anotar (no falla).
    const empty = opened();
    empty.decline(null, { chargeId: null, code: 'x', message: 'x' }, NOW);
    expect(empty.status).toBe('failed');
  });

  it('un cargo suelto se registra pagado y marcado para devolverlo', () => {
    const stray = Payment.stray({
      id: 'pay-2',
      orderId: 'order-1',
      charge: charge({ chargeId: 'chr_test_DUP' }),
      method: 'yape',
      now: NOW,
    });
    expect(stray.isStray).toBe(true);
    expect(stray.snapshot()).toMatchObject({
      status: 'paid',
      method: 'yape',
      providerChargeId: 'chr_test_DUP',
    });
  });

  it('persistedAs fija la versión esperada de la próxima escritura', () => {
    const payment = opened();
    payment.persistedAs(3);
    expect(payment.version).toBe(3);
  });
});

describe('Payment: devoluciones', () => {
  const request = (payment: Payment, id: string, amountCents: number, reason = 'Cliente desistió') =>
    payment.requestRefund({ refundId: id, amountCents, reason, actor: staff, now: NOW });

  it('solo se devuelve lo cobrado, con motivo y monto válido', () => {
    expect(code(request(opened(), 'r1', 100))).toBe('payments.not_refundable');
    const payment = paid();
    expect(code(request(payment, 'r1', 0))).toBe('payments.invalid_refund_amount');
    expect(code(request(payment, 'r1', 11_801))).toBe('payments.invalid_refund_amount');
    expect(code(request(payment, 'r1', 10.5))).toBe('payments.invalid_refund_amount');
    expect(code(request(payment, 'r1', 100, '   '))).toBe('payments.invalid_refund_reason');
    expect(code(request(payment, 'r1', 100, 'x'.repeat(251)))).toBe('payments.invalid_refund_reason');
  });

  it('parcial y luego total; una pendiente bloquea otra', () => {
    const payment = paid();
    expect(code(request(payment, 'r1', 1_800, '  Talla   equivocada '))).toBeNull();
    expect(payment.refundableCents()).toBe(10_000);
    expect(payment.pendingRefundId()).toBe('r1');
    expect(code(request(payment, 'r2', 100))).toBe('payments.refund_in_progress');
    payment.completeRefund('r1', 'ref_test_1', at(1));
    expect(payment.snapshot()).toMatchObject({
      status: 'partially_refunded',
      refundedCents: 1_800,
      refunds: [
        { id: 'r1', status: 'succeeded', reason: 'Talla equivocada', providerRefundId: 'ref_test_1' },
      ],
    });
    expect(code(request(payment, 'r2', 10_000))).toBeNull();
    payment.completeRefund('r2', 'ref_test_2', at(2));
    expect(payment.snapshot()).toMatchObject({ status: 'refunded', refundedCents: 11_800 });
    expect(payment.refundableCents()).toBe(0);
    // Repetir la confirmación no suma dos veces.
    payment.completeRefund('r2', 'ref_test_2', at(3));
    expect(payment.refundedCents).toBe(11_800);
  });

  it('una devolución rechazada no cambia lo devuelto y libera el monto', () => {
    const payment = paid();
    request(payment, 'r1', 5_000);
    payment.failRefund('r1', 'Cargo muy antiguo', at(1));
    payment.failRefund('r1', 'otra vez', at(2));
    expect(payment.snapshot()).toMatchObject({
      status: 'paid',
      refundedCents: 0,
      refunds: [{ status: 'failed', failureMessage: 'Cargo muy antiguo', processedAt: at(1) }],
    });
    expect(payment.refundableCents()).toBe(11_800);
    expect(payment.pendingRefundId()).toBeNull();
  });

  it('la conciliación da por hecha la pendiente si Culqi ya la devolvió; si no, la marca fallida', () => {
    const done = paid();
    request(done, 'r1', 2_000);
    done.reconcileRefunds(charge({ amountRefundedCents: 2_000 }), at(1));
    expect(done.snapshot()).toMatchObject({ refundedCents: 2_000, refunds: [{ status: 'succeeded' }] });

    const lost = paid();
    request(lost, 'r1', 2_000);
    lost.reconcileRefunds(charge({ amountRefundedCents: 0 }), at(1));
    expect(lost.snapshot()).toMatchObject({ refundedCents: 0, refunds: [{ status: 'failed' }] });

    const none = paid();
    none.reconcileRefunds(charge({ amountRefundedCents: 999 }), at(1));
    expect(none.snapshot().refunds).toEqual([]);
  });
});

function placedOrder(): Order {
  let sequence = 0;
  const input: PlaceOrderInput = {
    id: 'order-1',
    number: 10_001,
    customerId: 'customer-1',
    cartId: 'cart-1',
    contact: { email: 'ana@example.com', phone: '987654321', name: 'Ana Torres' },
    lines: [
      {
        variantId: 'v1',
        productId: 'p1',
        sku: 'MUG',
        productTitle: 'Taza',
        variantTitle: null,
        options: [],
        imageUrl: null,
        quantity: 2,
        unitPriceCents: 5_900,
        taxCategory: 'gravado',
        isGift: false,
        discounts: [
          {
            promotionId: 'promo-1',
            promotionClass: 'order',
            name: '10 %',
            couponCode: 'DIEZ',
            amountCents: 1_000,
          },
        ],
      },
    ],
    promotions: [
      {
        promotionId: 'promo-1',
        promotionClass: 'order',
        name: '10 %',
        couponCode: 'DIEZ',
        discountCents: 1_000,
      },
    ],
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
      name: 'Ana Torres',
      fiscalAddress: null,
    },
    igvRateBasisPoints: 1_800,
    termsVersionId: null,
    privacyVersionId: null,
    customerNote: null,
    client: { ip: null, userAgent: null },
    now: NOW,
    nextId: () => `id-${++sequence}`,
  };
  const result = Order.place(input);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('Payment: contracargos', () => {
  const dispute = (payment: Payment, id: string, amountCents: number, extra: Record<string, unknown> = {}) =>
    payment.openDispute({
      disputeId: id,
      amountCents,
      reason: null,
      providerDisputeId: null,
      evidenceDueAt: null,
      now: NOW,
      ...extra,
    });

  it('solo sobre el cobro principal pagado, sin devoluciones en curso y con datos válidos', () => {
    expect(code(dispute(opened(), 'd1', 100))).toBe('payments.not_disputable');
    const stray = Payment.stray({ id: 'p2', orderId: 'order-1', charge: charge(), method: 'card', now: NOW });
    expect(code(dispute(stray, 'd1', 100))).toBe('payments.not_disputable');
    const payment = paid();
    expect(code(dispute(payment, 'd1', 100, { reason: 'x'.repeat(251) }))).toBe('payments.invalid_dispute');
    expect(code(dispute(payment, 'd1', 100, { providerDisputeId: 'x'.repeat(81) }))).toBe(
      'payments.invalid_dispute',
    );
    expect(code(dispute(payment, 'd1', 1.5))).toBe('payments.invalid_dispute_amount');
    payment.requestRefund({ refundId: 'r1', amountCents: 800, reason: 'Atención', actor: staff, now: NOW });
    expect(code(dispute(payment, 'd1', 100))).toBe('payments.refund_in_progress');
    payment.completeRefund('r1', null, NOW);
    expect(code(dispute(payment, 'd1', 11_001))).toBe('payments.invalid_dispute_amount');
    expect(code(dispute(payment, 'd1', 11_000, { reason: '   ', providerDisputeId: ' dsp_1 ' }))).toBeNull();
    expect(payment.activeDispute()).toMatchObject({
      reason: null,
      providerDisputeId: 'dsp_1',
      status: 'open',
    });
    expect(payment.hasDispute('d1')).toBe(true);
    expect(payment.status).toBe('disputed');
  });

  it('ganado con una devolución previa vuelve a devuelto parcialmente; un id repetido de la pasarela se rechaza', () => {
    const payment = paid();
    payment.requestRefund({ refundId: 'r1', amountCents: 800, reason: 'Atención', actor: staff, now: NOW });
    payment.completeRefund('r1', null, NOW);
    expect(code(dispute(payment, 'd1', 1_000, { providerDisputeId: 'dsp_1' }))).toBeNull();
    expect(code(payment.resolveDispute({ disputeId: 'd1', outcome: 'won', now: at(1) }))).toBeNull();
    expect(payment.status).toBe('partially_refunded');
    expect(code(dispute(payment, 'd2', 1_000, { providerDisputeId: 'dsp_1' }))).toBe(
      'payments.dispute_exists',
    );
  });

  it('perdido parcial: queda devuelto parcialmente y el resto se puede devolver', () => {
    const payment = paid();
    dispute(payment, 'd1', 1_800);
    payment.resolveDispute({ disputeId: 'd1', outcome: 'lost', now: at(1) });
    expect(payment.status).toBe('partially_refunded');
    expect(payment.lostDisputeCents()).toBe(1_800);
    expect(payment.returnedCents()).toBe(1_800);
    expect(payment.refundableCents()).toBe(10_000);
    expect(payment.activeDispute()).toBeNull();
  });
});

describe('Order: devoluciones y cancelación tras pagar', () => {
  it('registra devoluciones parciales y totales en el historial visible', () => {
    const order = placedOrder();
    const total = order.totals.totalCents;
    expect(code(order.recordRefund({ refundedCents: 100, actor: staff, reason: 'x', now: NOW }))).toBe(
      'orders.not_refundable',
    );
    order.markPaid(NOW);
    expect(code(order.recordRefund({ refundedCents: 0, actor: staff, reason: 'x', now: NOW }))).toBe(
      'orders.not_refundable',
    );
    expect(
      code(order.recordRefund({ refundedCents: 500, actor: staff, reason: 'Falta una pieza', now: at(1) })),
    ).toBeNull();
    expect(order.paymentStatus).toBe('partially_refunded');
    expect(order.snapshot().events.at(-1)).toMatchObject({
      type: 'payment.refunded',
      note: 'Falta una pieza (S/ 5.00 devueltos en total)',
      visibleToCustomer: true,
      actor: staff,
    });
    order.recordRefund({ refundedCents: total, actor: staff, reason: 'Resto', now: at(2) });
    expect(order.paymentStatus).toBe('refunded');
  });

  it('solo se cancela un pedido pagado si está devuelto por completo y sin preparar; libera los canjes', () => {
    const order = placedOrder();
    order.markPaid(NOW);
    const cancel = () => order.cancel({ actor: staff, reason: 'Sin stock', now: at(3) });
    expect(code(cancel())).toBe('orders.cannot_cancel');
    order.recordRefund({ refundedCents: 100, actor: staff, reason: 'parcial', now: at(1) });
    expect(code(cancel())).toBe('orders.cannot_cancel');
    order.recordRefund({ refundedCents: order.totals.totalCents, actor: staff, reason: 'total', now: at(2) });
    expect(code(cancel())).toBeNull();
    expect(order.snapshot()).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'staff',
      redemptions: [{ status: 'released' }],
    });
    expect(order.snapshot().events.at(-1)).toMatchObject({ fromStatus: 'confirmed', toStatus: 'cancelled' });
  });

  it('un pago que llegó con el pedido cancelado se registra como devuelto', () => {
    const order = placedOrder();
    order.cancel({ actor: staff, reason: 'Duplicado', now: NOW });
    expect(
      code(order.recordRefund({ refundedCents: 11_800, actor: staff, reason: 'Tardío', now: at(1) })),
    ).toBeNull();
    expect(order.paymentStatus).toBe('refunded');
  });

  it('registra un contracargo y su resultado, fuera del historial visible', () => {
    const order = placedOrder();
    const dispute = { amountCents: 1_000, reason: null, actor: staff, now: NOW };
    expect(code(order.recordDispute(dispute))).toBe('orders.not_disputable');
    const resolution = {
      outcome: 'won' as const,
      amountCents: 1_000,
      returnedCents: 0,
      actor: staff,
      now: NOW,
    };
    expect(code(order.recordDisputeResolution(resolution))).toBe('orders.not_disputed');
    order.markPaid(NOW);
    expect(code(order.recordDispute({ ...dispute, reason: 'Desconoce' }))).toBeNull();
    expect(order.paymentStatus).toBe('disputed');
    expect(order.snapshot().events.at(-1)).toMatchObject({
      type: 'payment.disputed',
      note: 'Contracargo por S/ 10.00: Desconoce',
      visibleToCustomer: false,
    });
    expect(code(order.recordDisputeResolution({ ...resolution, returnedCents: 500 }))).toBeNull();
    expect(order.paymentStatus).toBe('partially_refunded');
    expect(order.snapshot().events.at(-1)).toMatchObject({
      type: 'payment.dispute_won',
      note: 'Contracargo ganado (S/ 10.00)',
    });
    order.recordDispute(dispute);
    expect(order.snapshot().events.at(-1)).toMatchObject({ note: 'Contracargo por S/ 10.00' });
    order.recordDisputeResolution({ ...resolution, outcome: 'lost', returnedCents: order.totals.totalCents });
    expect(order.paymentStatus).toBe('refunded');
    expect(order.snapshot().events.at(-1)).toMatchObject({ type: 'payment.dispute_lost' });
  });

  it('persistedAs fija la versión y vacía los eventos pendientes', () => {
    const order = placedOrder();
    order.persistedAs(4);
    expect(order.version).toBe(4);
    expect(order.pendingEvents()).toEqual([]);
    expect(order.fulfillmentStatus).toBe('unfulfilled');
  });
});

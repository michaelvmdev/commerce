import { type EventBus } from '@nestjs/cqrs';
import {
  ConcurrencyConflictError,
  type DomainError,
  FixedClock,
  type IdGenerator,
  type Result,
} from '@commerce/kernel';
import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { OrderNotifications } from '../../orders/application/order-notifications';

import { type GuestOrderAccess, type OrderRepository } from '../../orders/application/ports';
import { Order, type OrderProps, type PlaceOrderInput } from '../../orders/domain/order';
import { type ChargeDetails, Payment, type PaymentProps } from '../domain/payment';
import {
  GetPaymentSettingsHandler,
  HandlePaymentWebhookCommand,
  HandlePaymentWebhookHandler,
  ListOrderPaymentsHandler,
  ListOrderPaymentsQuery,
  PayOrderCommand,
  PayOrderHandler,
  type PayOrderInput,
  RefundOrderCommand,
  RefundOrderHandler,
  SyncPaymentCommand,
  SyncPaymentHandler,
} from './payment-commands';
import {
  type ChargeLookup,
  type ChargeRequest,
  type ChargeResult,
  type PaymentGateway,
  type PaymentRepository,
  type RefundResult,
  type StockReservationRequest,
  type StockReservationResult,
  type StockReservations,
  type WebhookInbox,
  type WebhookRecord,
} from './ports';
import { disputeResolvedMessage } from './dispute-events';
import { PaymentSettlement, ReturnRefundSucceeded } from './settlement';
import {
  ListDisputesHandler,
  ListDisputesQuery,
  OpenDisputeCommand,
  OpenDisputeHandler,
  ResolveDisputeCommand,
  ResolveDisputeHandler,
  SubmitDisputeEvidenceCommand,
  SubmitDisputeEvidenceHandler,
} from './dispute-commands';

const NOW = new Date('2026-12-14T15:00:00Z');

// ─── Dobles ───────────────────────────────────────────────────────────────────

class InMemoryOrders implements OrderRepository {
  readonly rows = new Map<string, OrderProps>();
  conflictsOnSave = 0;

  put(order: Order): void {
    this.rows.set(order.id, order.snapshot());
  }
  get(id: string): OrderProps {
    return this.rows.get(id)!;
  }
  nextNumber(): Promise<number> {
    return Promise.resolve(10_001);
  }
  findById(id: string): Promise<Order | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : Order.restore(row));
  }
  place(): Promise<never> {
    return Promise.reject(new Error('no usado'));
  }
  save(order: Order, expectedVersion: number): Promise<void> {
    this.apply(order, expectedVersion);
    return Promise.resolve();
  }
  dueForExpiry(): Promise<string[]> {
    return Promise.resolve([]);
  }
  apply(order: Order, expectedVersion: number): void {
    const current = this.rows.get(order.id)!;
    if (this.conflictsOnSave > 0) {
      this.conflictsOnSave -= 1;
      throw new ConcurrencyConflictError('Order', order.id);
    }
    if (current.version !== expectedVersion) throw new ConcurrencyConflictError('Order', order.id);
    this.rows.set(order.id, { ...order.snapshot(), version: expectedVersion + 1 });
  }
}

class InMemoryPayments implements PaymentRepository {
  readonly rows = new Map<string, PaymentProps>();
  failNextSave = false;
  saveError: Error | null = null;

  constructor(private readonly orders: InMemoryOrders) {}

  findById(id: string): Promise<Payment | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : Payment.restore(row));
  }
  findByOrder(orderId: string): Promise<Payment[]> {
    return Promise.resolve(
      [...this.rows.values()].filter((row) => row.orderId === orderId).map((row) => Payment.restore(row)),
    );
  }
  findByChargeId(chargeId: string): Promise<Payment | null> {
    const row = [...this.rows.values()].find((r) => r.providerChargeId === chargeId);
    return Promise.resolve(row === undefined ? null : Payment.restore(row));
  }
  findByDisputeId(disputeId: string): Promise<Payment | null> {
    const row = [...this.rows.values()].find((r) => r.disputes.some((d) => d.id === disputeId));
    return Promise.resolve(row === undefined ? null : Payment.restore(row));
  }
  save(
    payment: Payment,
    expectedVersion: number | null,
    order?: { readonly order: Order; readonly expectedVersion: number },
  ): Promise<void> {
    const s = payment.snapshot();
    if (this.failNextSave) {
      this.failNextSave = false;
      return Promise.reject(new ConcurrencyConflictError('Payment', s.id));
    }
    if (this.saveError !== null) {
      const error = this.saveError;
      this.saveError = null;
      return Promise.reject(error);
    }
    const current = this.rows.get(s.id);
    if (expectedVersion === null) {
      const mainExists = [...this.rows.values()].some((r) => r.orderId === s.orderId && !r.stray && !s.stray);
      if (current !== undefined || mainExists)
        return Promise.reject(new ConcurrencyConflictError('Payment', s.id));
    } else if (current?.version !== expectedVersion) {
      return Promise.reject(new ConcurrencyConflictError('Payment', s.id));
    }
    if (order !== undefined) this.orders.apply(order.order, order.expectedVersion);
    const version = expectedVersion === null ? 0 : expectedVersion + 1;
    this.rows.set(s.id, { ...s, version });
    payment.persistedAs(version);
    if (order !== undefined) order.order.persistedAs(order.expectedVersion + 1);
    return Promise.resolve();
  }
}

class FakeGateway implements PaymentGateway {
  enabled = true;
  publicKey: string | null = 'pk_test_abc';
  chargeResults: ChargeResult[] = [];
  refundResults: RefundResult[] = [];
  readonly lookups = new Map<string, ChargeLookup>();
  readonly charges: ChargeRequest[] = [];
  readonly refunds: { chargeId: string; amountCents: number; reason: string }[] = [];
  beforeChargeReturns: (() => void) | null = null;

  charge(request: ChargeRequest): Promise<ChargeResult> {
    this.charges.push(request);
    this.beforeChargeReturns?.();
    return Promise.resolve(this.chargeResults.shift() ?? { kind: 'unavailable', message: 'sin guion' });
  }
  getCharge(chargeId: string): Promise<ChargeLookup> {
    const lookup = this.lookups.get(chargeId);
    return lookup === undefined ? Promise.reject(new Error('Culqi caído')) : Promise.resolve(lookup);
  }
  refund(input: { chargeId: string; amountCents: number; reason: string }): Promise<RefundResult> {
    this.refunds.push(input);
    return Promise.resolve(
      this.refundResults.shift() ?? { kind: 'succeeded', refundId: `ref_test_${this.refunds.length}` },
    );
  }
  listCharges(): Promise<never[]> {
    return Promise.resolve([]);
  }
  listRefunds(): Promise<never[]> {
    return Promise.resolve([]);
  }
}

class FakeInbox implements WebhookInbox {
  readonly events = new Map<
    string,
    { id: string; processedAt: Date | null; note: string | null; error: string | null }
  >();

  receive(input: { externalEventId: string }): Promise<WebhookRecord> {
    const existing = this.events.get(input.externalEventId);
    if (existing?.processedAt) return Promise.resolve({ kind: 'duplicate' });
    const record = existing ?? {
      id: `evt-${this.events.size + 1}`,
      processedAt: null,
      note: null,
      error: null,
    };
    this.events.set(input.externalEventId, record);
    return Promise.resolve({ kind: 'new', id: record.id });
  }
  markProcessed(id: string, now: Date, note: string | null): Promise<void> {
    const record = [...this.events.values()].find((r) => r.id === id)!;
    Object.assign(record, { processedAt: now, note });
    return Promise.resolve();
  }
  markFailed(id: string, error: string): Promise<void> {
    Object.assign(
      [...this.events.values()].find((r) => r.id === id)!,
      { error },
    );
    return Promise.resolve();
  }
}

const guests: GuestOrderAccess = {
  cartIdForToken: (token: string) => Promise.resolve(token === 'guest-token' ? 'cart-guest' : null),
};

function sequence(prefix: string): IdGenerator {
  let n = 0;
  return { next: () => `${prefix}-${++n}` };
}

function placedOrder(overrides: Partial<PlaceOrderInput> = {}): Order {
  let n = 0;
  const result = Order.place({
    id: 'order-1',
    number: 10_001,
    customerId: 'customer-1',
    cartId: 'cart-1',
    contact: { email: 'ana@example.com', phone: '987654321', name: 'Ana María Torres Paz' },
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
    nextId: () => `line-${++n}`,
    ...overrides,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const TOTAL = 12_800;

const approved = (overrides: Partial<ChargeDetails> = {}): ChargeDetails => ({
  chargeId: 'chr_test_OK1',
  amountCents: TOTAL,
  currency: 'PEN',
  cardBrand: 'Visa',
  cardLast4: '1111',
  cardBin: '411111',
  installments: null,
  feeCents: 500,
  amountRefundedCents: 0,
  ...overrides,
});

function setup() {
  const clock = new FixedClock(NOW);
  const orders = new InMemoryOrders();
  const payments = new InMemoryPayments(orders);
  const gateway = new FakeGateway();
  const inbox = new FakeInbox();
  const ids = sequence('id');
  const notified: NotificationRequest[] = [];
  const published: unknown[] = [];
  const notifier: Notifier = {
    notify: async (request) => {
      notified.push(request);
      return { status: 'sent', logId: null };
    },
  };
  const settlement = new PaymentSettlement(
    payments,
    orders,
    gateway,
    ids,
    clock,
    new OrderNotifications(notifier, { storefrontUrl: 'https://tienda.pe' }),
    { publish: (event: unknown) => void published.push(event) } as unknown as EventBus,
  );
  const order = placedOrder();
  orders.put(order);
  const customer = { kind: 'customer' as const, customerId: 'customer-1' };
  const client = { ip: '203.0.113.7', userAgent: 'jest' };
  const card: PayOrderInput = {
    sourceId: 'tkn_test_abc',
    installments: null,
    deviceFingerprintId: 'device-1',
    authentication3DS: null,
  };
  const stock = new FakeStockReservations();
  const pay = new PayOrderHandler(orders, guests, payments, gateway, settlement, ids, clock, stock);
  return {
    stock,
    published,
    notified,
    clock,
    orders,
    payments,
    gateway,
    inbox,
    settlement,
    customer,
    client,
    card,
    pay: (
      input: Partial<PayOrderInput> = {},
      key = `key-${Math.random()}`,
      requester: PayOrderCommand['requester'] = customer,
      orderId = 'order-1',
    ) => pay.execute(new PayOrderCommand(orderId, requester, { ...card, ...input }, key, client)),
    webhook: new HandlePaymentWebhookHandler(inbox, payments, gateway, settlement, clock),
    refund: new RefundOrderHandler(orders, payments, settlement, ids, clock),
    sync: new SyncPaymentHandler(orders, payments, gateway, settlement, clock),
    list: new ListOrderPaymentsHandler(orders, payments),
    openDispute: new OpenDisputeHandler(orders, payments, ids, clock),
    disputeEvidence: new SubmitDisputeEvidenceHandler(orders, payments, clock),
    resolveDispute: new ResolveDisputeHandler(orders, payments, clock),
  };
}

class FakeStockReservations implements StockReservations {
  readonly requests: StockReservationRequest[] = [];
  results: StockReservationResult[] = [];
  async reserve(request: StockReservationRequest): Promise<StockReservationResult> {
    this.requests.push(request);
    return this.results.shift() ?? { kind: 'reserved', expiresAt: null };
  }
}

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}
function errorOf(result: Result<unknown, DomainError>): DomainError {
  if (result.ok) throw new Error('se esperaba un error');
  return result.error;
}

async function paidSetup() {
  const t = setup();
  t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
  value(await t.pay());
  return t;
}

// ─── Pruebas ──────────────────────────────────────────────────────────────────

describe('configuración pública', () => {
  it('expone la llave pública y si se puede cobrar', async () => {
    const gateway = new FakeGateway();
    expect(await new GetPaymentSettingsHandler(gateway).execute()).toEqual({
      provider: 'culqi',
      enabled: true,
      publicKey: 'pk_test_abc',
      currency: 'PEN',
    });
  });
});

describe('pagar un pedido', () => {
  it('aprobado: el pedido queda confirmado y pagado; la pasarela recibe metadata y antifraude', async () => {
    const t = setup();
    t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
    const outcome = value(await t.pay({ installments: 3 }, 'key-1'));
    expect(outcome).toMatchObject({
      status: 'paid',
      userMessage: null,
      payment: { status: 'paid', providerChargeId: 'chr_test_OK1', amountCents: TOTAL },
      order: { status: 'confirmed', paymentStatus: 'paid' },
    });
    expect(t.orders.get('order-1')).toMatchObject({ status: 'confirmed', version: 1 });
    const request = t.gateway.charges[0]!;
    expect(request).toMatchObject({
      amountCents: TOTAL,
      email: 'ana@example.com',
      sourceId: 'tkn_test_abc',
      installments: 3,
      description: 'Pedido #10001',
      metadata: { order_id: 'order-1', order_number: '10001' },
      antifraud: {
        firstName: 'Ana María',
        lastName: 'Torres Paz',
        address: 'Av. Larco 123',
        addressCity: 'MIRAFLORES',
        countryCode: 'PE',
        phoneNumber: '987654321',
        deviceFingerprintId: 'device-1',
      },
    });
    expect(request.metadata.payment_id).toBe(outcome.payment.id);
    expect(outcome.payment.attempts).toEqual([
      expect.objectContaining({ idempotencyKey: 'key-1', status: 'paid', ip: '203.0.113.7' }),
    ]);
    expect(t.notified).toEqual([
      expect.objectContaining({
        template: 'order_confirmation',
        to: 'ana@example.com',
        idempotencyKey: 'order_confirmation:order-1',
        source: { type: 'order.paid', id: 'order-1' },
        variables: expect.objectContaining({ orderNumber: '#10001' }),
      }),
    ]);
  });

  it('3DS: queda pendiente de autenticación y el segundo intento con los parámetros cobra', async () => {
    const t = setup();
    t.gateway.chargeResults.push({ kind: 'requires_authentication', userMessage: 'Autentícate' });
    const first = value(await t.pay());
    expect(first).toMatchObject({
      status: 'requires_authentication',
      userMessage: 'Autentícate',
      payment: { status: 'requires_action' },
      order: { status: 'pending_payment' },
    });
    t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
    const tds = {
      eci: '05',
      xid: 'x',
      cavv: 'c',
      protocolVersion: '2.1.0',
      directoryServerTransactionId: 'd',
    };
    expect(value(await t.pay({ authentication3DS: tds })).status).toBe('paid');
    expect(t.gateway.charges[1]!.authentication3DS).toEqual(tds);
  });

  it('rechazado: 422 con el mensaje para el cliente; se puede reintentar con otra tarjeta', async () => {
    const t = setup();
    t.gateway.chargeResults.push({
      kind: 'declined',
      chargeId: 'chr_test_NO',
      code: 'insufficient_funds',
      merchantMessage: 'Fondos insuficientes',
      userMessage: 'Tu tarjeta no tiene fondos',
    });
    const declined = errorOf(await t.pay());
    expect(declined).toMatchObject({
      code: 'payments.declined',
      message: 'Tu tarjeta no tiene fondos',
      details: { declineCode: 'insufficient_funds' },
    });
    const [stored] = await t.payments.findByOrder('order-1');
    expect(stored!.snapshot()).toMatchObject({ status: 'failed', failureCode: 'insufficient_funds' });
    t.gateway.chargeResults.push({
      kind: 'declined',
      chargeId: null,
      code: 'invalid_token',
      merchantMessage: 'Token usado',
      userMessage: null,
    });
    expect(errorOf(await t.pay()).message).toMatch(/rechazado/);
    t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
    expect(value(await t.pay()).status).toBe('paid');
    expect((await t.payments.findByOrder('order-1')).length).toBe(1);
  });

  it('sin respuesta de la pasarela: `processing` y otro intento espera', async () => {
    const t = setup();
    t.gateway.chargeResults.push({ kind: 'unavailable', message: 'timeout' });
    expect(value(await t.pay())).toMatchObject({ status: 'processing', payment: { status: 'pending' } });
    expect(errorOf(await t.pay()).code).toBe('payments.attempt_in_progress');
  });

  it('reserva el stock en el ERP antes de cobrar; sin stock o sin ERP no llama a la pasarela', async () => {
    const t = setup();
    t.stock.results.push(
      { kind: 'insufficient_stock', lines: [{ variantId: 'v1', requested: 2, available: 1 }] },
      { kind: 'unavailable', message: 'HTTP 503' },
    );
    const short = errorOf(await t.pay());
    expect(short).toMatchObject({ kind: 'business_rule', code: 'payments.insufficient_stock' });
    expect(short.details).toMatchObject({ lines: [{ variantId: 'v1', requested: 2, available: 1 }] });
    expect(errorOf(await t.pay())).toMatchObject({ kind: 'conflict', code: 'payments.stock_unavailable' });
    expect(t.gateway.charges).toHaveLength(0);
    expect(await t.payments.findByOrder('order-1')).toHaveLength(0);

    t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
    expect(value(await t.pay()).status).toBe('paid');
    expect(t.stock.requests.at(-1)).toEqual({
      orderId: 'order-1',
      lines: [expect.objectContaining({ variantId: 'v1' })],
    });
  });

  it('valida el pedido, el monto, el token y quién paga', async () => {
    const t = setup();
    expect(errorOf(await t.pay({ sourceId: 'crd_test_x' })).code).toBe('payments.invalid_source');
    expect(errorOf(await t.pay({}, 'k', { kind: 'customer', customerId: 'otro' })).code).toBe(
      'orders.not_found',
    );
    expect(errorOf(await t.pay({}, 'k', { kind: 'guest', cartToken: 'guest-token' })).code).toBe(
      'orders.not_found',
    );
    expect(errorOf(await t.pay({}, 'k', t.customer, 'missing')).code).toBe('orders.not_found');

    t.clock.advanceMs(31 * 60_000);
    expect(errorOf(await t.pay()).code).toBe('payments.order_expired');

    const cheap = setup();
    const base = placedOrder().snapshot();
    const mug = base.lines[0]!;
    cheap.orders.put(
      placedOrder({
        id: 'order-cheap',
        lines: [
          {
            variantId: 'v1',
            productId: mug.productId,
            sku: mug.sku,
            productTitle: mug.productTitle,
            variantTitle: null,
            options: [],
            imageUrl: null,
            quantity: 1,
            unitPriceCents: 50,
            taxCategory: 'gravado',
            isGift: false,
            discounts: [],
          },
        ],
        shipping: {
          methodId: 'm1',
          methodCode: 'pickup',
          methodName: 'Recojo',
          zoneCode: null,
          priceCents: 0,
          discountCents: 0,
          estimatedFrom: null,
          estimatedTo: null,
        },
      }),
    );
    expect(errorOf(await cheap.pay({}, 'k', cheap.customer, 'order-cheap')).code).toBe(
      'payments.amount_below_minimum',
    );

    const paid = await paidSetup();
    expect(errorOf(await paid.pay()).code).toBe('payments.order_not_payable');
    expect(paid.gateway.charges).toHaveLength(1);
  });

  it('el invitado paga con el token del carrito que originó el pedido', async () => {
    const t = setup();
    t.orders.put(placedOrder({ id: 'order-guest', customerId: null, cartId: 'cart-guest' }));
    t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
    const outcome = value(await t.pay({}, 'k', { kind: 'guest', cartToken: 'guest-token' }, 'order-guest'));
    expect(outcome.status).toBe('paid');
  });

  it('dos pestañas: si otra guardó antes, no se llama a la pasarela', async () => {
    const t = setup();
    t.payments.failNextSave = true;
    expect(errorOf(await t.pay()).code).toBe('payments.attempt_in_progress');
    expect(t.gateway.charges).toHaveLength(0);
    // Otros errores no se ocultan.
    const broken = setup();
    broken.payments.save = () => Promise.reject(new Error('BD caída'));
    await expect(broken.pay()).rejects.toThrow('BD caída');
  });

  it('si el pedido se canceló mientras se cobraba, el cobro se devuelve', async () => {
    const t = setup();
    t.gateway.beforeChargeReturns = () => {
      const order = Order.restore(t.orders.get('order-1'));
      order.cancel({ actor: { type: 'customer', id: 'customer-1' }, reason: 'Me arrepentí', now: NOW });
      t.orders.apply(order, 0);
    };
    t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
    expect(errorOf(await t.pay()).code).toBe('payments.order_not_payable');
    expect(t.gateway.refunds).toEqual([
      { chargeId: 'chr_test_OK1', amountCents: TOTAL, reason: 'solicitud_comprador' },
    ]);
    const [payment] = await t.payments.findByOrder('order-1');
    expect(payment!.snapshot()).toMatchObject({ status: 'refunded', refundedCents: TOTAL });
    expect(t.orders.get('order-1')).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' });
  });

  it('reintenta si el pedido cambió al confirmar el pago', async () => {
    const t = setup();
    t.orders.conflictsOnSave = 1;
    t.gateway.chargeResults.push({ kind: 'succeeded', charge: approved() });
    expect(value(await t.pay()).order.status).toBe('confirmed');
  });
});

describe('liquidación', () => {
  it('un segundo cargo aprobado (duplicado) se registra aparte y se devuelve', async () => {
    const t = await paidSetup();
    const [main] = await t.payments.findByOrder('order-1');
    const settled = await t.settlement.applyCharge(main!.id, null, approved({ chargeId: 'chr_test_DUP' }));
    expect(settled.outcome).toBe('refunded');
    expect(settled.payment.snapshot()).toMatchObject({
      stray: true,
      status: 'refunded',
      providerChargeId: 'chr_test_DUP',
    });
    expect(t.gateway.refunds.at(-1)).toEqual({
      chargeId: 'chr_test_DUP',
      amountCents: TOTAL,
      reason: 'duplicado',
    });
    // El mismo cargo suelto otra vez no se devuelve dos veces.
    expect(
      (await t.settlement.applyCharge(main!.id, null, approved({ chargeId: 'chr_test_DUP' }))).outcome,
    ).toBe('refunded');
    expect(t.gateway.refunds).toHaveLength(1);
    expect(t.orders.get('order-1').paymentStatus).toBe('paid');
  });

  it('se rinde tras varios conflictos seguidos y falla con datos inconsistentes', async () => {
    const t = setup();
    const payment = Payment.open({
      id: 'p-x',
      orderId: 'order-1',
      amountCents: TOTAL,
      method: 'card',
      now: NOW,
    });
    await t.payments.save(payment, null);
    t.orders.conflictsOnSave = 5;
    await expect(t.settlement.applyCharge('p-x', null, approved())).rejects.toBeInstanceOf(
      ConcurrencyConflictError,
    );
    await expect(t.settlement.applyCharge('nope', null, approved())).rejects.toThrow('inexistente');
    await expect(t.settlement.executeRefund(payment, 'r-x', 'duplicado', null)).rejects.toThrow(
      'inexistente',
    );
  });
});

describe('liquidación: errores', () => {
  it('no oculta errores de la BD, de un pedido inexistente ni de una regla del dominio', async () => {
    const t = setup();
    const payment = Payment.open({
      id: 'p-x',
      orderId: 'order-1',
      amountCents: TOTAL,
      method: 'card',
      now: NOW,
    });
    await t.payments.save(payment, null);
    const save = t.payments.save.bind(t.payments);
    t.payments.save = () => Promise.reject(new Error('BD caída'));
    await expect(t.settlement.applyCharge('p-x', null, approved())).rejects.toThrow('BD caída');
    t.payments.save = save;

    const orphan = Payment.open({
      id: 'p-o',
      orderId: 'order-x',
      amountCents: TOTAL,
      method: 'card',
      now: NOW,
    });
    t.payments.rows.set('p-o', orphan.snapshot());
    await expect(t.settlement.applyCharge('p-o', null, approved())).rejects.toThrow(
      'Pedido order-x inexistente',
    );

    // Registrar una devolución en un pedido impago contradice el dominio: es un error de programa.
    const pending = await t.orders.findById('order-1');
    await expect(
      t.settlement.saveRefunded(
        payment,
        payment.version,
        { order: pending!, actor: { type: 'system', id: null }, reason: 'x', cancel: false },
        NOW,
        'refund-x',
      ),
    ).rejects.toThrow('El pedido no tiene un pago que devolver');
  });
});

describe('webhook', () => {
  const event = (id: string, data: unknown) =>
    new HandlePaymentWebhookCommand(id, 'charge.creation.succeeded', data, {}, true);

  it('aplica un cobro cuya respuesta se perdió, consultando el cargo a Culqi; repetido = duplicado', async () => {
    const t = setup();
    t.gateway.chargeResults.push({ kind: 'unavailable', message: 'timeout' });
    const processing = value(await t.pay());
    t.gateway.lookups.set('chr_test_OK1', {
      kind: 'succeeded',
      charge: approved(),
      metadata: {
        order_id: 'order-1',
        payment_id: processing.payment.id,
        attempt_id: processing.payment.attempts[0]!.id,
      },
    });
    expect(await t.webhook.execute(event('evt_1', { object: 'charge', id: 'chr_test_OK1' }))).toBe(
      'processed',
    );
    expect(t.orders.get('order-1')).toMatchObject({ status: 'confirmed' });
    expect(await t.webhook.execute(event('evt_1', { object: 'charge', id: 'chr_test_OK1' }))).toBe(
      'duplicate',
    );
    expect(await t.webhook.execute(event('evt_2', { object: 'charge', id: 'chr_test_OK1' }))).toBe('ignored');
    expect(t.inbox.events.get('evt_2')!.note).toBe('already_applied');
    // El cargo ya aplicado no vuelve a avisar.
    expect(t.notified.map((n) => n.template)).toEqual(['order_confirmation']);
  });

  it('ignora lo que no es un cargo nuestro', async () => {
    const t = setup();
    expect(await t.webhook.execute(event('e1', { object: 'refund', id: 'ref_test_1' }))).toBe('ignored');
    expect(await t.webhook.execute(event('e2', null))).toBe('ignored');
    expect(await t.webhook.execute(event('e3', { object: 'charge', id: 'otro' }))).toBe('ignored');
    t.gateway.lookups.set('chr_test_GONE', { kind: 'not_found' });
    expect(await t.webhook.execute(event('e4', { object: 'charge', id: 'chr_test_GONE' }))).toBe('ignored');
    t.gateway.lookups.set('chr_test_ALIEN', { kind: 'succeeded', charge: approved(), metadata: {} });
    expect(await t.webhook.execute(event('e5', { object: 'charge', id: 'chr_test_ALIEN' }))).toBe('ignored');
    expect([...t.inbox.events.values()].map((e) => e.note)).toEqual([
      'not_a_charge',
      'not_a_charge',
      'not_a_charge',
      'charge_not_found',
      'unknown_payment',
    ]);
  });

  it('un cargo rechazado resuelve el intento en curso; con el pago ya pagado no cambia nada', async () => {
    const t = setup();
    t.gateway.chargeResults.push({ kind: 'unavailable', message: 'timeout' });
    const processing = value(await t.pay());
    const metadata = { order_id: 'order-1', payment_id: processing.payment.id };
    t.gateway.lookups.set('chr_test_NO', {
      kind: 'failed',
      chargeId: 'chr_test_NO',
      code: 'fraud',
      message: 'Fraude',
      metadata,
    });
    expect(await t.webhook.execute(event('e1', { object: 'charge', id: 'chr_test_NO' }))).toBe('processed');
    const [payment] = await t.payments.findByOrder('order-1');
    expect(payment!.snapshot()).toMatchObject({ status: 'failed', failureCode: 'fraud' });

    const paid = await paidSetup();
    const [main] = await paid.payments.findByOrder('order-1');
    paid.gateway.lookups.set('chr_test_NO', {
      kind: 'failed',
      chargeId: 'chr_test_NO',
      code: 'fraud',
      message: 'Fraude',
      metadata: { order_id: 'order-1', payment_id: main!.id },
    });
    expect(await paid.webhook.execute(event('e1', { object: 'charge', id: 'chr_test_NO' }))).toBe('ignored');
  });

  it('si falla, anota el error y deja que Culqi reintente', async () => {
    const t = setup();
    await expect(t.webhook.execute(event('e1', { object: 'charge', id: 'chr_test_DOWN' }))).rejects.toThrow(
      'Culqi caído',
    );
    expect(t.inbox.events.get('e1')).toMatchObject({ processedAt: null, error: 'Culqi caído' });
  });
});

describe('devoluciones desde el backoffice', () => {
  const refund = (t: ReturnType<typeof setup>, amount: number, cancel = false, version = 1) =>
    t.refund.execute(
      new RefundOrderCommand('order-1', 'staff-1', amount, 'Producto agotado', cancel, version),
    );

  it('parcial: el pedido queda devuelto parcialmente y se ve en la lista de pagos', async () => {
    const t = await paidSetup();
    const result = value(await refund(t, 2_000));
    expect(result.order).toMatchObject({
      paymentStatus: 'partially_refunded',
      status: 'confirmed',
      version: 2,
    });
    expect(result.payments[0]).toMatchObject({
      status: 'partially_refunded',
      refundedCents: 2_000,
      refunds: [
        {
          status: 'succeeded',
          providerRefundId: 'ref_test_1',
          requestedBy: { type: 'staff', id: 'staff-1' },
        },
      ],
    });
    expect(t.notified.at(-1)).toMatchObject({
      template: 'refund_completed',
      idempotencyKey: `refund_completed:${result.payments[0]!.refunds[0]!.id}`,
      variables: { orderNumber: '#10001', amount: 'S/ 20.00', cancelled: false },
    });
    const listed = value(await t.list.execute(new ListOrderPaymentsQuery('order-1')));
    expect(listed.payments).toHaveLength(1);
    expect(errorOf(await t.list.execute(new ListOrderPaymentsQuery('missing'))).code).toBe(
      'orders.not_found',
    );
  });

  it('total con cancelación: el pedido se cancela', async () => {
    const t = await paidSetup();
    const result = value(await refund(t, TOTAL, true));
    expect(result.order).toMatchObject({
      status: 'cancelled',
      paymentStatus: 'refunded',
      cancelledBy: 'staff',
    });
    expect(t.notified.at(-1)).toMatchObject({ template: 'refund_completed', variables: { cancelled: true } });
  });

  it('valida versión, pago, monto y estado antes de llamar a Culqi', async () => {
    const t = setup();
    expect(errorOf(await refund(t, 100, false, 0)).code).toBe('payments.not_refundable');
    expect(
      errorOf(await t.refund.execute(new RefundOrderCommand('missing', 's', 1, 'x', false, 0))).code,
    ).toBe('orders.not_found');
    const paid = await paidSetup();
    expect(errorOf(await refund(paid, 100, false, 0))).toMatchObject({
      code: 'orders.version_mismatch',
      details: { currentVersion: 1 },
    });
    expect(errorOf(await refund(paid, 100, true)).code).toBe('payments.cancel_requires_full_refund');
    expect(errorOf(await refund(paid, TOTAL + 1)).code).toBe('payments.invalid_refund_amount');
    const order = Order.restore({ ...paid.orders.get('order-1'), fulfillmentStatus: 'shipped' });
    paid.orders.rows.set('order-1', order.snapshot());
    expect(errorOf(await refund(paid, TOTAL, true)).code).toBe('orders.cannot_cancel');
    expect(paid.gateway.refunds).toHaveLength(0);
  });

  it('rechazada por Culqi, sin respuesta o en conflicto', async () => {
    const t = await paidSetup();
    t.gateway.refundResults.push({ kind: 'failed', message: 'Cargo con contracargo' });
    expect(errorOf(await refund(t, 1_000))).toMatchObject({
      code: 'payments.refund_failed',
      message: 'Culqi rechazó la devolución: Cargo con contracargo',
    });
    t.gateway.refundResults.push({ kind: 'unavailable', message: 'timeout' });
    expect(errorOf(await refund(t, 1_000)).code).toBe('payments.refund_pending');
    expect(errorOf(await refund(t, 1_000)).code).toBe('payments.refund_in_progress');

    const other = await paidSetup();
    other.payments.failNextSave = true;
    expect(errorOf(await refund(other, 1_000)).code).toBe('payments.refund_in_progress');
    const broken = await paidSetup();
    broken.payments.save = () => Promise.reject(new Error('BD caída'));
    await expect(refund(broken, 1_000)).rejects.toThrow('BD caída');
  });

  it('una devolución de una solicitud de devolución avisa a returns al confirmarse', async () => {
    const t = await paidSetup();
    value(
      await t.refund.execute(
        new RefundOrderCommand('order-1', 'staff-1', 1_000, 'Devolución RMA 1', false, 1, 'return-1'),
      ),
    );
    expect(t.published).toEqual([
      expect.objectContaining({ orderId: 'order-1', returnRequestId: 'return-1', refundedAt: NOW }),
    ]);
    expect(t.published[0]).toBeInstanceOf(ReturnRefundSucceeded);
    value(await refund(t, 1_000, false, 2));
    expect(t.published).toHaveLength(1);
  });

  it('si el pedido cambió al registrar la devolución, lo recarga y la registra igual', async () => {
    const t = await paidSetup();
    t.orders.conflictsOnSave = 1;
    expect(value(await refund(t, 1_000)).order.paymentStatus).toBe('partially_refunded');
    const stubborn = await paidSetup();
    stubborn.orders.conflictsOnSave = 5;
    await expect(refund(stubborn, 1_000)).rejects.toBeInstanceOf(ConcurrencyConflictError);
  });
});

describe('conciliación', () => {
  it('resuelve una devolución pendiente según lo devuelto en Culqi', async () => {
    const t = await paidSetup();
    t.gateway.refundResults.push({ kind: 'unavailable', message: 'timeout' });
    await t.refund.execute(new RefundOrderCommand('order-1', 'staff-1', 3_000, 'Parcial', false, 1));
    const [payment] = await t.payments.findByOrder('order-1');
    t.gateway.lookups.set('chr_test_OK1', {
      kind: 'succeeded',
      charge: approved({ amountRefundedCents: 3_000 }),
      metadata: {},
    });
    const synced = value(await t.sync.execute(new SyncPaymentCommand(payment!.id, 'staff-2')));
    expect(synced.payments[0]).toMatchObject({ refundedCents: 3_000, refunds: [{ status: 'succeeded' }] });
    expect(synced.order.paymentStatus).toBe('partially_refunded');
    // Sin pendientes: no hace nada.
    expect(
      value(await t.sync.execute(new SyncPaymentCommand(payment!.id, 'staff-2'))).payments[0]!.refundedCents,
    ).toBe(3_000);
  });

  it('una devolución que Culqi no registró queda fallida', async () => {
    const t = await paidSetup();
    t.gateway.refundResults.push({ kind: 'unavailable', message: 'timeout' });
    await t.refund.execute(new RefundOrderCommand('order-1', 'staff-1', 3_000, 'Parcial', false, 1));
    const [payment] = await t.payments.findByOrder('order-1');
    t.gateway.lookups.set('chr_test_OK1', { kind: 'succeeded', charge: approved(), metadata: {} });
    const synced = value(await t.sync.execute(new SyncPaymentCommand(payment!.id, 'staff-2')));
    expect(synced.payments[0]).toMatchObject({ refundedCents: 0, refunds: [{ status: 'failed' }] });
  });

  it('aplica un cargo aprobado que no se registró (rechazado por error en la respuesta)', async () => {
    const t = setup();
    t.gateway.chargeResults.push({
      kind: 'declined',
      chargeId: 'chr_test_OK1',
      code: 'review',
      merchantMessage: 'En revisión',
      userMessage: null,
    });
    await t.pay();
    const [payment] = await t.payments.findByOrder('order-1');
    t.gateway.lookups.set('chr_test_OK1', { kind: 'succeeded', charge: approved(), metadata: {} });
    const synced = value(await t.sync.execute(new SyncPaymentCommand(payment!.id, 'staff-2')));
    expect(synced.order.status).toBe('confirmed');
  });

  it('sin cargo conocido no consulta; pago inexistente = 404', async () => {
    const t = setup();
    t.gateway.chargeResults.push({ kind: 'unavailable', message: 'timeout' });
    await t.pay();
    const [payment] = await t.payments.findByOrder('order-1');
    expect(value(await t.sync.execute(new SyncPaymentCommand(payment!.id, 's'))).order.status).toBe(
      'pending_payment',
    );
    expect(errorOf(await t.sync.execute(new SyncPaymentCommand('missing', 's'))).code).toBe(
      'payments.not_found',
    );
  });
});

describe('contracargos', () => {
  const open = (
    t: Awaited<ReturnType<typeof paidSetup>>,
    amountCents: number,
    version = 1,
    orderId = 'order-1',
  ) =>
    t.openDispute.execute(
      new OpenDisputeCommand(
        orderId,
        'staff-1',
        {
          amountCents,
          reason: '  Cliente   desconoce el cargo ',
          providerDisputeId: 'dsp_1',
          evidenceDueAt: new Date('2026-12-24T00:00:00Z'),
        },
        version,
      ),
    );

  it('se registra, bloquea las devoluciones, se defiende y se gana: el pago vuelve a como estaba', async () => {
    const t = await paidSetup();
    const opened = value(await open(t, 5_000));
    expect(opened.order).toMatchObject({ paymentStatus: 'disputed', version: 2 });
    const payment = opened.payments[0]!;
    expect(payment).toMatchObject({
      status: 'disputed',
      disputes: [
        {
          amountCents: 5_000,
          reason: 'Cliente desconoce el cargo',
          providerDisputeId: 'dsp_1',
          status: 'open',
        },
      ],
    });
    expect(Payment.restore(payment).refundableCents()).toBe(0);
    const blocked = await t.refund.execute(
      new RefundOrderCommand('order-1', 'staff-1', 1_000, 'Atención', false, 2),
    );
    expect(errorOf(blocked).code).toBe('payments.dispute_open');
    expect(errorOf(await open(t, 1_000, 2)).code).toBe('payments.dispute_open');

    const disputeId = payment.disputes[0]!.id;
    const defended = value(
      await t.disputeEvidence.execute(new SubmitDisputeEvidenceCommand(disputeId, 'staff-2', 'Guía firmada')),
    );
    expect(defended.payments[0]!.disputes[0]).toMatchObject({
      status: 'evidence_submitted',
      evidence: { notes: 'Guía firmada', submittedById: 'staff-2', submittedAt: NOW },
    });
    expect(
      errorOf(await t.disputeEvidence.execute(new SubmitDisputeEvidenceCommand(disputeId, 'staff-2', 'x')))
        .code,
    ).toBe('payments.invalid_dispute_evidence');

    const won = value(await t.resolveDispute.execute(new ResolveDisputeCommand(disputeId, 'staff-1', 'won')));
    expect(won.order).toMatchObject({ paymentStatus: 'paid' });
    expect(won.payments[0]).toMatchObject({ status: 'paid', disputes: [{ status: 'won', resolvedAt: NOW }] });
    expect(Payment.restore(won.payments[0]!).refundableCents()).toBe(TOTAL);
    expect(t.orders.get('order-1').status).toBe('confirmed');
    expect(
      errorOf(await t.resolveDispute.execute(new ResolveDisputeCommand(disputeId, 'staff-1', 'lost'))).code,
    ).toBe('payments.dispute_closed');
  });

  it('perdido: lo objetado cuenta como devuelto y solo queda por devolver el resto', async () => {
    const t = await paidSetup();
    value(await t.refund.execute(new RefundOrderCommand('order-1', 'staff-1', 1_000, 'Atención', false, 1)));
    const opened = value(await open(t, TOTAL - 1_000, 2));
    const disputeId = opened.payments[0]!.disputes[0]!.id;
    const lost = value(
      await t.resolveDispute.execute(new ResolveDisputeCommand(disputeId, 'staff-1', 'lost')),
    );
    expect(lost.order).toMatchObject({ paymentStatus: 'refunded' });
    expect(lost.payments[0]).toMatchObject({ status: 'refunded', refundedCents: 1_000 });
    expect(Payment.restore(lost.payments[0]!).refundableCents()).toBe(0);
  });

  it('valida pedido, versión, cobro, monto y lo que no existe', async () => {
    const t = await paidSetup();
    expect(errorOf(await open(t, 1_000, 1, 'missing')).code).toBe('orders.not_found');
    expect(errorOf(await open(t, 1_000, 0)).code).toBe('orders.version_mismatch');
    expect(errorOf(await open(t, TOTAL + 1)).code).toBe('payments.invalid_dispute_amount');
    expect(errorOf(await open(t, 0)).code).toBe('payments.invalid_dispute_amount');
    expect(
      errorOf(await t.disputeEvidence.execute(new SubmitDisputeEvidenceCommand('nope', 's', 'Guía'))).code,
    ).toBe('payments.dispute_not_found');
    expect(errorOf(await t.resolveDispute.execute(new ResolveDisputeCommand('nope', 's', 'won'))).code).toBe(
      'payments.dispute_not_found',
    );

    const unpaid = setup();
    expect(errorOf(await open(unpaid as Awaited<ReturnType<typeof paidSetup>>, 1_000, 0)).code).toBe(
      'payments.not_disputable',
    );
  });

  it('si el pago cambió mientras tanto responde 409', async () => {
    const t = await paidSetup();
    t.payments.failNextSave = true;
    expect(errorOf(await open(t, 1_000)).code).toBe('payments.version_mismatch');
    const opened = value(await open(t, 1_000));
    const disputeId = opened.payments[0]!.disputes[0]!.id;
    t.payments.failNextSave = true;
    expect(
      errorOf(await t.disputeEvidence.execute(new SubmitDisputeEvidenceCommand(disputeId, 's', 'Guía'))).code,
    ).toBe('payments.version_mismatch');
    t.payments.failNextSave = true;
    expect(
      errorOf(await t.resolveDispute.execute(new ResolveDisputeCommand(disputeId, 's', 'won'))).code,
    ).toBe('payments.version_mismatch');
  });

  it('otros errores al guardar se propagan; un pedido que no acompaña al pago no se toca', async () => {
    const t = await paidSetup();
    t.payments.saveError = new Error('db caída');
    await expect(open(t, 1_000)).rejects.toThrow('db caída');
    t.orders.rows.set('order-1', { ...t.orders.get('order-1'), paymentStatus: 'refunded' });
    expect(errorOf(await open(t, 1_000)).code).toBe('orders.not_disputable');
    t.orders.rows.set('order-1', { ...t.orders.get('order-1'), paymentStatus: 'paid' });
    const disputeId = value(await open(t, 1_000)).payments[0]!.disputes[0]!.id;

    t.payments.saveError = new Error('db caída');
    await expect(
      t.disputeEvidence.execute(new SubmitDisputeEvidenceCommand(disputeId, 's', 'Guía')),
    ).rejects.toThrow('db caída');
    t.payments.saveError = new Error('db caída');
    await expect(t.resolveDispute.execute(new ResolveDisputeCommand(disputeId, 's', 'won'))).rejects.toThrow(
      'db caída',
    );
    t.orders.rows.set('order-1', { ...t.orders.get('order-1'), paymentStatus: 'paid' });
    expect(
      errorOf(await t.resolveDispute.execute(new ResolveDisputeCommand(disputeId, 's', 'won'))).code,
    ).toBe('orders.not_disputed');

    const orderRow = t.orders.get('order-1');
    t.orders.rows.delete('order-1');
    expect(
      errorOf(await t.disputeEvidence.execute(new SubmitDisputeEvidenceCommand(disputeId, 's', 'Guía'))).code,
    ).toBe('orders.not_found');
    expect(
      errorOf(await t.resolveDispute.execute(new ResolveDisputeCommand(disputeId, 's', 'won'))).code,
    ).toBe('orders.not_found');
    t.orders.rows.set('order-1', orderRow);
  });

  it('el evento de resultado exige un contracargo resuelto', () => {
    const charge = { orderId: 'o', orderNumber: 1, paymentId: 'p', chargeId: 'chr_1' };
    const dispute = {
      id: '0193a1b2-c3d4-7e5f-8a6b-00000000d001',
      amountCents: 100,
      reason: null,
      providerDisputeId: null,
      status: 'open' as const,
      evidenceDueAt: null,
      evidence: null,
      openedAt: NOW,
      resolvedAt: null,
    };
    expect(() => disputeResolvedMessage(charge, dispute, 'e')).toThrow('no está resuelto');
    const lost = disputeResolvedMessage(
      { ...charge, orderId: '0193a1b2-c3d4-7e5f-8a6b-00000000d002' },
      { ...dispute, status: 'lost' },
      '0193a1b2-c3d4-7e5f-8a6b-00000000d003',
    );
    expect(lost).toMatchObject({
      occurredAt: NOW,
      payload: { outcome: 'lost', resolvedAt: NOW.toISOString() },
    });
  });

  it('la bandeja delega en la consulta', async () => {
    const calls: unknown[] = [];
    const handler = new ListDisputesHandler({
      list: async (filter) => {
        calls.push(filter);
        return { items: [], total: 0 };
      },
    });
    const filter = { status: 'open' as const, q: null, page: 1, pageSize: 20 };
    expect(await handler.execute(new ListDisputesQuery(filter))).toEqual({ items: [], total: 0 });
    expect(calls).toEqual([filter]);
  });
});

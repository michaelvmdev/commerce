import { ConcurrencyConflictError, type DomainError, FixedClock, type Result } from '@commerce/kernel';
import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { OrderNotifications, orderConfirmationVariables } from './order-notifications';

import { type IdempotencyStore } from '../../../shared/application/idempotency';
import { type UbigeoDirectory, type UbigeoPlace } from '../../../shared/application/geography';
import { type CartIdentity, type CartLineView, type CartView } from '../../cart/application/cart-access';
import { Order, type OrderProps } from '../domain/order';
import { type CheckoutRequest, PlaceOrderCommand, PlaceOrderHandler } from './checkout';
import {
  CancelOrderCommand,
  CancelOrderHandler,
  CompleteOrdersCommand,
  CompleteOrdersHandler,
  ExpireOrdersCommand,
  ExpireOrdersHandler,
  GetOrderHandler,
  GetOrderQuery,
  ListOrdersHandler,
  ListOrdersQuery,
} from './order-commands';
import {
  type CheckoutCarts,
  type CheckoutCartSnapshot,
  type CheckoutCustomer,
  type CheckoutDirectory,
  type CompletionCandidate,
  type GuestOrderAccess,
  type OrderListFilter,
  type OrderQueries,
  type OrderRepository,
  type PlaceOutcome,
  type SavedAddress,
} from './ports';

const NOW = new Date('2026-12-14T15:00:00Z');

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}
function failure(result: Result<unknown, DomainError>): DomainError {
  if (result.ok) throw new Error('Se esperaba un error');
  return result.error;
}

const MIRAFLORES: UbigeoPlace = {
  code: '150122',
  department: 'Lima',
  province: 'Lima',
  district: 'Miraflores',
};
const CUSCO: UbigeoPlace = { code: '080101', department: 'Cusco', province: 'Cusco', district: 'Cusco' };

const line: CartLineView = {
  id: 'line-1',
  variantId: 'v-1',
  productId: 'p-1',
  sku: 'POLO-M',
  title: 'Polo',
  variantTitle: 'M',
  slug: 'polo',
  imageUrl: null,
  options: [{ name: 'Talla', value: 'M' }],
  quantity: 2,
  unitPriceCents: 5_000,
  compareAtPriceCents: null,
  lineTotalCents: 10_000,
  discountCents: 1_000,
  netTotalCents: 9_000,
  discounts: [{ promotionId: 'promo-10', name: '10 %', couponCode: 'HOLA', amountCents: 1_000 }],
  taxCategory: 'gravado',
  quantityRules: null,
  isGift: false,
  addedAt: NOW,
  issues: [],
};

function cartView(overrides: Partial<CartView> = {}): CartView {
  return {
    id: 'cart-1',
    currency: 'PEN',
    lines: [line],
    savedForLater: [],
    totals: {
      itemCount: 2,
      subtotalCents: 10_000,
      discountCents: 1_000,
      shippingCents: 0,
      totalCents: 9_000,
      taxableCents: 7_627,
      igvCents: 1_373,
      exoneratedCents: 0,
      unaffectedCents: 0,
    },
    promotions: [
      {
        promotionId: 'promo-10',
        name: '10 %',
        promotionClass: 'order',
        couponCode: 'HOLA',
        discountCents: 1_000,
      },
      {
        promotionId: 'promo-ship',
        name: 'Envío gratis',
        promotionClass: 'shipping',
        couponCode: null,
        discountCents: 1_500,
      },
      {
        promotionId: 'promo-other',
        name: 'Envío express',
        promotionClass: 'shipping',
        couponCode: null,
        discountCents: 900,
      },
    ],
    coupons: [],
    promotionHints: [],
    shipping: {
      ubigeo: MIRAFLORES,
      covered: true,
      zoneCode: 'lima',
      options: [
        {
          methodId: 'm-std',
          methodCode: 'standard',
          name: 'Estándar',
          kind: 'home_delivery',
          description: null,
          priceCents: 1_500,
          discountCents: 1_500,
          finalPriceCents: 0,
          delivery: { from: '2026-12-16', to: '2026-12-17' },
          promotionId: 'promo-ship',
          couponCode: null,
        },
      ],
      selectedMethodId: 'm-std',
    },
    igvRateBasisPoints: 1_800,
    checkoutReady: true,
    ...overrides,
  } as CartView;
}

class FakeCarts implements CheckoutCarts {
  snapshot: CheckoutCartSnapshot | null = { cartId: 'cart-1', cartVersion: 4, view: cartView() };
  calls: { identity: CartIdentity; email: string | null }[] = [];
  load(identity: CartIdentity, email: string | null): Promise<CheckoutCartSnapshot | null> {
    this.calls.push({ identity, email });
    return Promise.resolve(this.snapshot);
  }
}

const savedAddress: SavedAddress = {
  recipientName: 'Ana Torres',
  phone: '+51987654321',
  ubigeoCode: '150122',
  addressLine1: 'Av. Larco 123',
  addressLine2: null,
  reference: 'Frente al parque',
  latitude: null,
  longitude: null,
};

class FakeDirectory implements CheckoutDirectory {
  customers = new Map<string, CheckoutCustomer>([
    ['customer-1', { email: 'ana@example.com', firstName: 'Ana', lastName: 'Torres', phone: null }],
  ]);
  addresses = new Map<string, SavedAddress>([['customer-1/addr-1', savedAddress]]);
  customer(id: string): Promise<CheckoutCustomer | null> {
    return Promise.resolve(this.customers.get(id) ?? null);
  }
  savedAddress(customerId: string, addressId: string): Promise<SavedAddress | null> {
    return Promise.resolve(this.addresses.get(`${customerId}/${addressId}`) ?? null);
  }
  currentLegalVersion(code: string): Promise<string | null> {
    return Promise.resolve(code === 'terms' ? 'terms-v2' : null);
  }
}

class FakeOrders implements OrderRepository {
  rows = new Map<string, OrderProps>();
  outcome: PlaceOutcome = { kind: 'placed' };
  placedWith: { id: string; expectedVersion: number } | null = null;
  conflictOnSave = false;
  number = 10_000;
  nextNumber(): Promise<number> {
    return Promise.resolve(++this.number);
  }
  findById(id: string): Promise<Order | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : Order.restore(row));
  }
  place(order: Order, cart: { id: string; expectedVersion: number }): Promise<PlaceOutcome> {
    this.placedWith = cart;
    if (this.outcome.kind === 'placed') this.rows.set(order.id, order.snapshot());
    return Promise.resolve(this.outcome);
  }
  save(order: Order, expectedVersion: number): Promise<void> {
    const current = this.rows.get(order.id)!;
    if (this.conflictOnSave || current.version !== expectedVersion)
      throw new ConcurrencyConflictError('Order', order.id);
    this.rows.set(order.id, { ...order.snapshot(), version: expectedVersion + 1 });
    return Promise.resolve();
  }
  dueForExpiry(now: Date): Promise<string[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.status === 'pending_payment' && row.expiresAt !== null && row.expiresAt <= now)
        .map((row) => row.id)
        .concat('missing-order'),
    );
  }
}

const ubigeos: UbigeoDirectory = {
  find: (code: string) => Promise.resolve([MIRAFLORES, CUSCO].find((place) => place.code === code) ?? null),
  departments: () => Promise.resolve([]),
  provinces: () => Promise.resolve([]),
  districts: () => Promise.resolve([]),
};

const request: CheckoutRequest = {
  contact: { email: null, name: null, phone: null },
  shippingAddress: { kind: 'saved', addressId: 'addr-1' },
  invoice: {
    kind: 'boleta',
    documentType: 'dni',
    documentNumber: '12345678',
    name: 'Ana Torres',
    fiscalAddress: null,
  },
  acceptTerms: true,
  expectedTotalCents: 9_000,
  customerNote: null,
};

const guestRequest: CheckoutRequest = {
  ...request,
  contact: { email: 'Invitado@Example.com', name: null, phone: '912345678' },
  shippingAddress: {
    kind: 'new',
    address: { ...savedAddress, recipientName: ' Luis Pérez ', phone: '912 345 678' },
  },
};

const customer: CartIdentity = { kind: 'customer', customerId: 'customer-1' };
const guest: CartIdentity = { kind: 'guest', token: 'guest-token' };
const client = { ip: '203.0.113.7', userAgent: 'jest' };

function setup() {
  const carts = new FakeCarts();
  const directory = new FakeDirectory();
  const orders = new FakeOrders();
  let id = 0;
  const ids = { next: () => `id-${++id}` };
  const clock = new FixedClock(NOW);
  const guests: GuestOrderAccess = {
    cartIdForToken: (token: string) => Promise.resolve(token === 'guest-token' ? 'cart-1' : null),
  };
  const idempotency: IdempotencyStore = {
    begin: () => Promise.resolve({ kind: 'started' }),
    complete: () => Promise.resolve(),
    abandon: () => Promise.resolve(),
    purgeExpired: () => Promise.resolve(3),
  };
  const queries: OrderQueries & { last: OrderListFilter | null } = {
    last: null,
    list(filter: OrderListFilter) {
      this.last = filter;
      return Promise.resolve({ items: [], total: 0 });
    },
  };
  const notified: NotificationRequest[] = [];
  const notifier: Notifier = {
    notify: async (request) => {
      notified.push(request);
      return { status: 'sent', logId: null };
    },
  };
  const notifications = new OrderNotifications(notifier, { storefrontUrl: 'https://tienda.pe' });
  const policies = { returnWindowDays: async () => 30, paymentWindowMinutes: async () => 30 };
  return {
    carts,
    directory,
    orders,
    clock,
    queries,
    checkout: new PlaceOrderHandler(carts, directory, orders, ubigeos, policies, clock, ids),
    get: new GetOrderHandler(orders, guests),
    list: new ListOrdersHandler(queries),
    notified,
    cancel: new CancelOrderHandler(orders, guests, clock, notifications),
    expire: new ExpireOrdersHandler(orders, idempotency, clock, notifications),
  };
}

describe('checkout', () => {
  it('cliente con dirección de su libreta: pedido con todo congelado y canjes por reservar', async () => {
    const t = setup();
    const order = value(await t.checkout.execute(new PlaceOrderCommand(customer, request, client)));
    expect(t.carts.calls).toEqual([{ identity: customer, email: null }]);
    expect(t.orders.placedWith).toEqual({ id: 'cart-1', expectedVersion: 4 });
    expect(order).toMatchObject({
      number: 10_001,
      customerId: 'customer-1',
      cartId: 'cart-1',
      email: 'ana@example.com',
      customerName: 'Ana Torres',
      phone: '+51987654321',
      status: 'pending_payment',
      termsVersionId: 'terms-v2',
      privacyVersionId: null,
      client,
      shippingAddress: { district: 'Miraflores', reference: 'Frente al parque' },
      shippingLine: { methodCode: 'standard', zoneCode: 'lima', priceCents: 1_500, discountCents: 1_500 },
      totals: { itemsSubtotalCents: 10_000, orderDiscountCents: 1_000, totalCents: 9_000 },
    });
    expect(order.lines[0]!.adjustments).toEqual([
      expect.objectContaining({ source: 'order_allocation', promotionId: 'promo-10', couponCode: 'HOLA' }),
    ]);
    // La de envío de otro método no se canjea.
    expect(order.redemptions.map((r) => [r.promotionId, r.discountCents])).toEqual([
      ['promo-10', 1_000],
      ['promo-ship', 1_500],
    ]);
  });

  it('invitado: correo obligatorio, revalida promociones con él y toma el nombre de quien recibe', async () => {
    const t = setup();
    expect(
      failure(
        await t.checkout.execute(
          new PlaceOrderCommand(
            guest,
            { ...guestRequest, contact: { ...guestRequest.contact, email: null } },
            client,
          ),
        ),
      ).code,
    ).toBe('checkout.email_required');
    const order = value(await t.checkout.execute(new PlaceOrderCommand(guest, guestRequest, client)));
    expect(t.carts.calls.at(-1)).toEqual({ identity: guest, email: 'invitado@example.com' });
    expect(order).toMatchObject({
      customerId: null,
      email: 'invitado@example.com',
      customerName: 'Luis Pérez',
      phone: '+51912345678',
      shippingAddress: { recipientName: 'Luis Pérez', phone: '+51912345678' },
    });
  });

  it('omite líneas sin precio (no deberían llegar: el carrito ya exige checkoutReady)', async () => {
    const t = setup();
    t.carts.snapshot = {
      cartId: 'cart-1',
      cartVersion: 4,
      view: cartView({ lines: [line, { ...line, id: 'line-x', unitPriceCents: null, discounts: [] }] }),
    };
    const order = value(await t.checkout.execute(new PlaceOrderCommand(customer, request, client)));
    expect(order.lines).toHaveLength(1);
  });

  const cases: [string, (t: ReturnType<typeof setup>) => [CartIdentity, CheckoutRequest], string][] = [
    [
      'sin aceptar los términos',
      () => [customer, { ...request, acceptTerms: false }],
      'checkout.terms_required',
    ],
    [
      'cuenta inexistente',
      (t) => {
        t.directory.customers.clear();
        return [customer, request];
      },
      'checkout.customer_not_found',
    ],
    [
      'dirección guardada de otro',
      () => [customer, { ...request, shippingAddress: { kind: 'saved', addressId: 'x' } }],
      'checkout.address_not_found',
    ],
    [
      'invitado con dirección guardada',
      () => [guest, { ...guestRequest, shippingAddress: { kind: 'saved', addressId: 'addr-1' } }],
      'checkout.address_not_found',
    ],
    [
      'dirección nueva inválida',
      () => [
        guest,
        {
          ...guestRequest,
          shippingAddress: { kind: 'new', address: { ...savedAddress, addressLine1: ' ' } },
        },
      ],
      'customers.invalid_address_line',
    ],
    [
      'distrito inexistente',
      () => [
        guest,
        {
          ...guestRequest,
          shippingAddress: { kind: 'new', address: { ...savedAddress, ubigeoCode: '150199' } },
        },
      ],
      'checkout.ubigeo_not_found',
    ],
    [
      'sin carrito',
      (t) => {
        t.carts.snapshot = null;
        return [customer, request];
      },
      'checkout.cart_empty',
    ],
    [
      'carrito vacío',
      (t) => {
        t.carts.snapshot = { cartId: 'cart-1', cartVersion: 1, view: cartView({ lines: [] }) };
        return [customer, request];
      },
      'checkout.cart_empty',
    ],
    [
      'sin destino de envío',
      (t) => {
        t.carts.snapshot = { cartId: 'cart-1', cartVersion: 1, view: cartView({ shipping: null }) };
        return [customer, request];
      },
      'checkout.shipping_required',
    ],
    [
      'dirección en otro distrito',
      () => [
        guest,
        {
          ...guestRequest,
          shippingAddress: { kind: 'new', address: { ...savedAddress, ubigeoCode: '080101' } },
        },
      ],
      'checkout.address_mismatch',
    ],
    [
      'distrito sin cobertura',
      (t) => {
        t.carts.snapshot = {
          cartId: 'cart-1',
          cartVersion: 1,
          view: cartView({
            shipping: { ...cartView().shipping!, covered: false, options: [], selectedMethodId: null },
          }),
        };
        return [customer, request];
      },
      'checkout.shipping_unavailable',
    ],
    [
      'total distinto del que vio',
      () => [customer, { ...request, expectedTotalCents: 8_000 }],
      'checkout.total_changed',
    ],
    [
      'datos del comprobante inválidos',
      () => [customer, { ...request, invoice: { ...request.invoice, kind: 'factura' } }],
      'orders.factura_requires_ruc',
    ],
    [
      'carrito cambiado al guardar',
      (t) => {
        t.orders.outcome = { kind: 'cart_changed' };
        return [customer, request];
      },
      'checkout.cart_changed',
    ],
    [
      'promoción agotada al guardar',
      (t) => {
        t.orders.outcome = { kind: 'promotion_unavailable', promotionId: 'promo-10', couponCode: 'HOLA' };
        return [customer, request];
      },
      'checkout.promotion_unavailable',
    ],
  ];

  it.each(cases)('rechaza: %s', async (_name: string, arrange, expected: string) => {
    const t = setup();
    const [identity, body] = arrange(t);
    expect(failure(await t.checkout.execute(new PlaceOrderCommand(identity, body, client))).code).toBe(
      expected,
    );
  });

  it('informa qué líneas bloquean el checkout (el cambio de precio no bloquea)', async () => {
    const t = setup();
    t.carts.snapshot = {
      cartId: 'cart-1',
      cartVersion: 1,
      view: cartView({
        checkoutReady: false,
        lines: [
          { ...line, issues: [{ code: 'unavailable' }] },
          { ...line, id: 'line-2', issues: [{ code: 'price_changed', previousCents: 1, currentCents: 2 }] },
        ],
      }),
    };
    const error = failure(await t.checkout.execute(new PlaceOrderCommand(customer, request, client)));
    expect(error.code).toBe('checkout.cart_not_ready');
    expect(error.details).toEqual({ lines: [{ lineId: 'line-1', issues: ['unavailable'] }] });
  });

  it('no crea el pedido si su total no cuadra con el del carrito', async () => {
    const t = setup();
    const view = cartView();
    t.carts.snapshot = {
      cartId: 'cart-1',
      cartVersion: 1,
      view: { ...view, totals: { ...view.totals, totalCents: 9_001 } },
    };
    const error = failure(
      await t.checkout.execute(
        new PlaceOrderCommand(customer, { ...request, expectedTotalCents: 9_001 }, client),
      ),
    );
    expect(error.code).toBe('checkout.total_changed');
    expect(t.orders.placedWith).toBeNull();
  });
});

describe('ver, listar, cancelar y vencer pedidos', () => {
  async function placed(identity: CartIdentity = customer) {
    const t = setup();
    const order = value(
      await t.checkout.execute(
        new PlaceOrderCommand(identity, identity.kind === 'guest' ? guestRequest : request, client),
      ),
    );
    return { t, order };
  }

  it('el dueño, el invitado con el token de su carrito y el personal lo ven; nadie más', async () => {
    const { t, order } = await placed();
    expect(
      value(await t.get.execute(new GetOrderQuery(order.id, { kind: 'customer', customerId: 'customer-1' })))
        .id,
    ).toBe(order.id);
    expect(
      value(await t.get.execute(new GetOrderQuery(order.id, { kind: 'staff', staffId: 's-1' }))).id,
    ).toBe(order.id);
    for (const requester of [
      { kind: 'customer' as const, customerId: 'otro' },
      // Un pedido con cliente no se abre con el token del carrito.
      { kind: 'guest' as const, cartToken: 'guest-token' },
    ]) {
      expect(failure(await t.get.execute(new GetOrderQuery(order.id, requester))).code).toBe(
        'orders.not_found',
      );
    }
    expect(
      failure(await t.get.execute(new GetOrderQuery('nope', { kind: 'staff', staffId: 's' }))).code,
    ).toBe('orders.not_found');

    const g = await placed(guest);
    expect(
      value(await g.t.get.execute(new GetOrderQuery(g.order.id, { kind: 'guest', cartToken: 'guest-token' })))
        .id,
    ).toBe(g.order.id);
    for (const cartToken of ['otro-token', null]) {
      expect(
        failure(await g.t.get.execute(new GetOrderQuery(g.order.id, { kind: 'guest', cartToken }))).code,
      ).toBe('orders.not_found');
    }

    // Con el enlace firmado (verificado en el borde para ese pedido), también con sesión.
    for (const customerId of [null, 'customer-9']) {
      const link = { kind: 'guest_link' as const, orderId: g.order.id, customerId };
      expect(value(await g.t.get.execute(new GetOrderQuery(g.order.id, link))).id).toBe(g.order.id);
    }
    // El enlace de un pedido no abre otro, ni un pedido que ya es de otra cuenta.
    expect(
      failure(
        await t.get.execute(
          new GetOrderQuery(order.id, { kind: 'guest_link', orderId: g.order.id, customerId: null }),
        ),
      ).code,
    ).toBe('orders.not_found');
    for (const customerId of [null, 'otro']) {
      expect(
        failure(
          await t.get.execute(
            new GetOrderQuery(order.id, { kind: 'guest_link', orderId: order.id, customerId }),
          ),
        ).code,
      ).toBe('orders.not_found');
    }
    // Si ya pasó a la cuenta de quien abre el enlace, lo sigue viendo.
    expect(
      value(
        await t.get.execute(
          new GetOrderQuery(order.id, {
            kind: 'guest_link',
            orderId: order.id,
            customerId: order.customerId,
          }),
        ),
      ).id,
    ).toBe(order.id);
  });

  it('lista con el texto recortado', async () => {
    const t = setup();
    await t.list.execute(new ListOrdersQuery('customer-1', 'pending_payment', '  #10001 ', 2, 10));
    expect(t.queries.last).toEqual({
      customerId: 'customer-1',
      status: 'pending_payment',
      text: '#10001',
      page: 2,
      pageSize: 10,
    });
    await t.list.execute(new ListOrdersQuery(null, null, '   ', 1, 20));
    expect(t.queries.last?.text).toBeNull();
  });

  it('el cliente cancela con motivo por defecto; libera los canjes y sube la versión', async () => {
    const { t, order } = await placed();
    const cancelled = value(
      await t.cancel.execute(
        new CancelOrderCommand(order.id, { kind: 'customer', customerId: 'customer-1' }, null, null),
      ),
    );
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Cancelado por el cliente',
      version: 1,
    });
    expect(cancelled.redemptions.every((r) => r.status === 'released')).toBe(true);
    expect(cancelled.events.at(-1)).toMatchObject({
      type: 'order.cancelled',
      actor: { type: 'customer', id: 'customer-1' },
    });
    expect(t.notified).toEqual([
      expect.objectContaining({
        template: 'order_cancelled',
        idempotencyKey: `order_cancelled:${order.id}`,
        source: { type: 'order.cancelled', id: order.id },
        variables: expect.objectContaining({
          expired: false,
          reason: 'Cancelado por el cliente',
          storeUrl: 'https://tienda.pe',
        }),
      }),
    ]);
  });

  it('el invitado cancela con su token', async () => {
    const { t, order } = await placed(guest);
    const cancelled = value(
      await t.cancel.execute(
        new CancelOrderCommand(order.id, { kind: 'guest', cartToken: 'guest-token' }, ' Duplicado ', null),
      ),
    );
    expect(cancelled).toMatchObject({
      cancelReason: 'Duplicado',
      events: expect.arrayContaining([expect.objectContaining({ actor: { type: 'customer', id: null } })]),
    });
  });

  it('el personal necesita motivo y la versión que vio', async () => {
    const { t, order } = await placed();
    const staff = { kind: 'staff' as const, staffId: 'staff-1' };
    expect(failure(await t.cancel.execute(new CancelOrderCommand(order.id, staff, null, 0))).code).toBe(
      'orders.invalid_cancel_reason',
    );
    const mismatch = failure(await t.cancel.execute(new CancelOrderCommand(order.id, staff, 'Fraude', 7)));
    expect(mismatch).toMatchObject({ code: 'orders.version_mismatch', details: { currentVersion: 0 } });
    t.orders.conflictOnSave = true;
    expect(failure(await t.cancel.execute(new CancelOrderCommand(order.id, staff, 'Fraude', 0))).code).toBe(
      'orders.version_mismatch',
    );
    t.orders.conflictOnSave = false;
    expect(
      value(await t.cancel.execute(new CancelOrderCommand(order.id, staff, 'Fraude', 0))).cancelledBy,
    ).toBe('staff');
    expect(failure(await t.cancel.execute(new CancelOrderCommand('nope', staff, 'Fraude', null))).code).toBe(
      'orders.not_found',
    );
  });

  it('otros errores al guardar no se ocultan', async () => {
    const { t, order } = await placed();
    t.orders.save = () => Promise.reject(new Error('boom'));
    await expect(
      t.cancel.execute(
        new CancelOrderCommand(order.id, { kind: 'customer', customerId: 'customer-1' }, null, null),
      ),
    ).rejects.toThrow('boom');
  });

  it('vence los impagos pasado el plazo, salta los que cambiaron y purga claves', async () => {
    const { t, order } = await placed();
    expect(await t.expire.execute(new ExpireOrdersCommand())).toEqual({
      expired: 0,
      purgedIdempotencyKeys: 3,
    });
    t.clock.set(new Date(NOW.getTime() + 31 * 60_000));
    const second = Order.restore({ ...order, id: 'order-2' });
    t.orders.rows.set('order-2', second.snapshot());
    // Ya no está vencible (lo pagaron entre la búsqueda y la carga).
    const paid = Order.restore({ ...order, id: 'order-3' });
    value(paid.markPaid(NOW));
    t.orders.rows.set('order-3', paid.snapshot());
    t.orders.dueForExpiry = () => Promise.resolve([order.id, 'order-2', 'order-3', 'missing']);
    const originalSave = t.orders.save.bind(t.orders);
    t.orders.save = (o: Order, v: number) =>
      o.id === 'order-2' ? Promise.reject(new ConcurrencyConflictError('Order', o.id)) : originalSave(o, v);
    expect(await t.expire.execute(new ExpireOrdersCommand(10))).toEqual({
      expired: 1,
      purgedIdempotencyKeys: 3,
    });
    expect(t.orders.rows.get(order.id)).toMatchObject({ status: 'cancelled', cancelledBy: 'system' });
    // Solo el que venció avisa (el que chocó se reintenta en la próxima pasada).
    expect(t.notified).toEqual([
      expect.objectContaining({
        template: 'order_cancelled',
        source: { type: 'order.expired', id: order.id },
        variables: expect.objectContaining({ expired: true, reason: null }),
      }),
    ]);

    t.orders.save = () => Promise.reject(new Error('boom'));
    t.orders.dueForExpiry = () => Promise.resolve(['order-2']);
    await expect(t.expire.execute(new ExpireOrdersCommand())).rejects.toThrow('boom');
  });
});

describe('cerrar pedidos entregados', () => {
  it('cierra los que vencieron su plazo (el vigente al comprar), salta el resto y los que chocan', async () => {
    const t = setup();
    const placedOrder = value(await t.checkout.execute(new PlaceOrderCommand(customer, request, client)));
    const delivered = (id: string) => {
      const order = Order.restore({ ...placedOrder, id });
      value(order.markPaid(NOW));
      order.updateFulfillment('delivered', NOW);
      t.orders.rows.set(id, { ...order.snapshot(), version: 3 });
    };
    ['due', 'recent', 'short-window', 'conflict'].forEach(delivered);
    // Entregado el 14/12 (Lima): con 30 días vence el 13/01; con 7 días, el 21/12.
    const deliveredAt = NOW;
    const otherDay = new Date('2026-12-20T15:00:00Z');
    const candidates: CompletionCandidate[] = [
      { id: 'due', placedAt: NOW, lastDeliveredAt: deliveredAt },
      { id: 'recent', placedAt: NOW, lastDeliveredAt: new Date('2027-01-10T15:00:00Z') },
      { id: 'short-window', placedAt: otherDay, lastDeliveredAt: otherDay },
      { id: 'conflict', placedAt: NOW, lastDeliveredAt: deliveredAt },
      { id: 'missing', placedAt: NOW, lastDeliveredAt: deliveredAt },
    ];
    const windowCalls: Date[] = [];
    const policies = {
      returnWindowDays: async (placedAt: Date) => {
        windowCalls.push(placedAt);
        return placedAt === otherDay ? 7 : 30;
      },
      paymentWindowMinutes: async () => 30,
    };
    const originalSave = t.orders.save.bind(t.orders);
    t.orders.save = (o: Order, v: number) =>
      o.id === 'conflict' ? Promise.reject(new ConcurrencyConflictError('Order', o.id)) : originalSave(o, v);
    t.clock.set(new Date('2027-01-14T15:00:00Z'));
    let limit = 0;
    const handler = new CompleteOrdersHandler(
      {
        delivered: (l: number) => {
          limit = l;
          return Promise.resolve(candidates);
        },
      },
      t.orders,
      policies,
      t.clock,
    );

    expect(await handler.execute(new CompleteOrdersCommand())).toEqual({ checked: 5, completed: 2 });
    expect(limit).toBe(500);
    expect(t.orders.rows.get('due')).toMatchObject({ status: 'completed', version: 4 });
    expect(t.orders.rows.get('short-window')).toMatchObject({ status: 'completed' });
    expect(t.orders.rows.get('recent')).toMatchObject({ status: 'confirmed', completedAt: null });
    expect(t.orders.rows.get('conflict')).toMatchObject({ status: 'confirmed' });
    // Una consulta del plazo por día de compra.
    expect(windowCalls).toEqual([NOW, otherDay]);

    // Ya cerrado: no se vuelve a cerrar; un error inesperado al guardar se propaga.
    expect(await handler.execute(new CompleteOrdersCommand(10))).toEqual({ checked: 5, completed: 0 });
    t.orders.save = () => Promise.reject(new Error('boom'));
    await expect(handler.execute(new CompleteOrdersCommand())).rejects.toThrow('boom');
  });
});

describe('variables del correo de confirmación', () => {
  it('líneas, descuentos, envío, dirección, comprobante y enlace solo con cuenta', async () => {
    const order = value(await setup().checkout.execute(new PlaceOrderCommand(customer, request, client)));
    const vars = orderConfirmationVariables(order, 'https://tienda.pe/');
    expect(vars).toMatchObject({
      orderNumber: `#${order.number}`,
      orderUrl: `https://tienda.pe/cuenta/pedidos/${order.id}`,
      shippingMethod: order.shippingLine.methodName,
    });
    expect((vars.lines as unknown[]).length).toBe(order.lines.length);
    expect(String(vars.address)).toContain(order.shippingAddress.district);
    expect(String(vars.invoice)).toMatch(/^(Boleta|Factura) a nombre de /);

    const variant = (over: Partial<OrderProps>) =>
      orderConfirmationVariables({ ...order, ...over }, 'https://tienda.pe');
    const guestVars = variant({
      customerId: null,
      totals: {
        ...order.totals,
        itemsDiscountCents: 0,
        orderDiscountCents: 0,
        shippingCents: 900,
        shippingDiscountCents: 900,
      },
      shippingLine: { ...order.shippingLine, estimatedFrom: '2027-01-09', estimatedTo: '2027-01-09' },
      shippingAddress: { ...order.shippingAddress, addressLine2: null, reference: 'Frente al parque' },
      lines: order.lines.map((line) => ({
        ...line,
        isGift: true,
        totalCents: 0,
        variantTitle: null,
        options: [{ name: 'Color', value: 'Rojo' }],
      })),
    });
    expect(
      orderConfirmationVariables({ ...order, customerId: null }, 'https://tienda.pe', 'a'.repeat(40))
        .orderUrl,
    ).toBe(`https://tienda.pe/pedido/${order.id}?acceso=${'a'.repeat(40)}`);
    expect(guestVars).toMatchObject({
      orderUrl: null,
      discount: null,
      shipping: 'Gratis',
      estimatedDelivery: 'el 09/01/2027',
    });
    expect(String(guestVars.address)).toContain('Referencia: Frente al parque');
    expect((guestVars.lines as { title: string; details: string; total: string }[])[0]).toMatchObject({
      details: 'Color: Rojo',
      total: 'Gratis',
    });
    expect((guestVars.lines as { title: string }[])[0]!.title).toMatch(/\(regalo\)$/);
    expect(
      variant({
        shippingLine: { ...order.shippingLine, estimatedFrom: '2027-01-09', estimatedTo: '2027-01-11' },
      }).estimatedDelivery,
    ).toBe('entre el 09/01/2027 y el 11/01/2027');
    expect(
      variant({ shippingLine: { ...order.shippingLine, estimatedFrom: null, estimatedTo: null } })
        .estimatedDelivery,
    ).toBeNull();
  });
});

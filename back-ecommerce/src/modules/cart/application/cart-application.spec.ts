import {
  ConcurrencyConflictError,
  type DomainError,
  FixedClock,
  type IdGenerator,
  type Result,
} from '@commerce/kernel';
import { Cart, type CartProps } from '../domain/cart';
import { type VariantOffer } from '../domain/cart-pricing';
import { type CartRepository } from '../domain/repositories';
import { CartAccess, type CartIdentity, type CartMutation } from './cart-access';
import {
  AddCartItemCommand,
  AddCartItemHandler,
  ChangeCartLineCommand,
  ChangeCartLineHandler,
  ClearCartCommand,
  ClearCartHandler,
  GetCartHandler,
  GetCartQuery,
  MergeGuestCartCommand,
  MergeGuestCartHandler,
  PurgeGuestCartsCommand,
  PurgeGuestCartsHandler,
} from './commands';
import { type CartCatalog, type CartShipping, type CartTokens, type TaxRates } from './ports';
import {
  ChooseCartShippingCommand,
  ChooseCartShippingHandler,
  ClearCartShippingCommand,
  ClearCartShippingHandler,
} from './shipping';
import { type UbigeoDirectory } from '../../../shared/application/geography';
import { type QuoteRequest } from '../../shipping/application/shipping-quoter';
import { type ShippingQuote } from '../../shipping/domain/shipping-quote';
import {
  ApplyCartCouponCommand,
  ApplyCartCouponHandler,
  RemoveCartCouponCommand,
  RemoveCartCouponHandler,
} from './coupons';
import { type PromotionQueries } from '../../promotions/application/ports';
import { PromotionEvaluator } from '../../promotions/application/promotion-evaluator';
import { type CouponCodeRecord, type Shopper } from '../../promotions/domain/eligibility';
import { type PromotionProps } from '../../promotions/domain/promotion';

class InMemoryCarts implements CartRepository {
  readonly rows = new Map<string, CartProps>();
  /** Simula una lectura hecha justo antes de que otra petición cambiara el estado del carrito. */
  staleReads = false;

  findActiveByCustomer(customerId: string): Promise<Cart | null> {
    return this.find((row) => row.customerId === customerId);
  }
  findActiveByTokenHash(tokenHash: string): Promise<Cart | null> {
    return this.find((row) => row.tokenHash === tokenHash);
  }
  save(cart: Cart): Promise<void> {
    this.write(cart);
    return Promise.resolve();
  }
  saveAll(carts: readonly Cart[]): Promise<void> {
    carts.forEach((cart) => this.write(cart));
    return Promise.resolve();
  }
  deleteInactiveGuestCarts(before: Date, limit: number): Promise<number> {
    const doomed = [...this.rows.values()]
      .filter((row) => row.customerId === null && row.status !== 'converted' && row.lastActivityAt < before)
      .slice(0, limit);
    doomed.forEach((row) => this.rows.delete(row.id));
    return Promise.resolve(doomed.length);
  }

  private find(match: (row: CartProps) => boolean): Promise<Cart | null> {
    const row = [...this.rows.values()].find(
      (candidate) => (this.staleReads || candidate.status === 'active') && match(candidate),
    );
    return Promise.resolve(row === undefined ? null : Cart.restore(row));
  }

  private write(cart: Cart): void {
    const props = cart.snapshot();
    const stored = this.rows.get(props.id);
    if (stored !== undefined && stored.version !== props.version)
      throw new ConcurrencyConflictError('Cart', props.id);
    this.rows.set(props.id, { ...props, version: stored === undefined ? 0 : props.version + 1 });
  }
}

class FakeCatalog implements CartCatalog {
  readonly offersById = new Map<string, VariantOffer>();

  set(variantId: string, overrides: Partial<VariantOffer> = {}): void {
    this.offersById.set(variantId, {
      variantId,
      productId: `p-${variantId}`,
      sku: variantId.toUpperCase(),
      productTitle: `Producto ${variantId}`,
      variantTitle: null,
      slug: `producto-${variantId}`,
      imageUrl: null,
      options: [],
      sellable: true,
      priceCents: 5900,
      compareAtPriceCents: null,
      taxCategory: 'gravado',
      rules: { min: 1, max: null, step: 1 },
      availableQuantity: null,
      allowBackorder: false,
      weightGrams: null,
      ...overrides,
    });
  }

  offers(variantIds: readonly string[]): Promise<Map<string, VariantOffer>> {
    return Promise.resolve(
      new Map(variantIds.flatMap((id) => (this.offersById.has(id) ? [[id, this.offersById.get(id)!]] : []))),
    );
  }
}

const taxRates: TaxRates = { igvBasisPoints: () => Promise.resolve(1800) };

/** Promociones en memoria (el motor y el evaluador son los reales). */
class FakePromotions implements Pick<
  PromotionQueries,
  'activeAutomatic' | 'couponCodes' | 'shopper' | 'productFacts'
> {
  readonly promotions: PromotionProps[] = [];
  readonly codes: CouponCodeRecord[] = [];

  add(overrides: Partial<PromotionProps>, couponCode?: string): PromotionProps {
    const promotion: PromotionProps = {
      id: `promo-${this.promotions.length + 1}`,
      approval: null,
      code: `PROMO${this.promotions.length + 1}`,
      name: 'Promo',
      publicName: 'Promo',
      description: null,
      promotionClass: 'order',
      trigger: couponCode === undefined ? 'automatic' : 'coupon',
      priority: 0,
      startsAt: new Date('2026-12-01T00:00:00Z'),
      endsAt: new Date('2026-12-31T00:00:00Z'),
      exclusive: false,
      stopFurtherRules: false,
      combinesWithProduct: false,
      combinesWithOrder: false,
      usageLimitTotal: null,
      usageLimitPerCustomer: null,
      maxApplicationsPerOrder: null,
      maxDiscountCents: null,
      budgetCents: null,
      minimumUnitsAvailable: null,
      termsVersionId: null,
      excludeDiscountedItems: false,
      conditionLogic: 'all',
      conditions: [],
      action: { type: 'percentage_off_order', percent: 10 },
      targets: [],
      eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: [] },
      status: 'active',
      usedCount: 0,
      reservedCount: 0,
      budgetUsedCents: 0,
      createdByStaffId: null,
      version: 0,
      ...overrides,
    };
    this.promotions.push(promotion);
    if (couponCode !== undefined) {
      this.codes.push({
        id: `code-${couponCode}`,
        couponId: `coupon-${couponCode}`,
        promotionId: promotion.id,
        kind: 'generic',
        code: couponCode,
        customerId: null,
        usedCount: 0,
        reservedCount: 0,
        usageLimitPerCode: null,
        isActive: true,
        expiresAt: null,
      });
    }
    return promotion;
  }

  activeAutomatic(): Promise<PromotionProps[]> {
    return Promise.resolve(this.promotions.filter((p) => p.trigger === 'automatic' && p.status === 'active'));
  }
  couponCodes(codes: readonly string[]): Promise<{ code: CouponCodeRecord; promotion: PromotionProps }[]> {
    return Promise.resolve(
      this.codes
        .filter((code) => codes.includes(code.code))
        .map((code) => ({ code, promotion: this.promotions.find((p) => p.id === code.promotionId)! })),
    );
  }
  shopper({ customerId }: { customerId: string | null }): Promise<Shopper> {
    return Promise.resolve({ customerId, paidOrders: 0, usageByPromotion: new Map() });
  }
  productFacts(): Promise<Map<string, { categoryIds: string[]; brandId: null; tags: string[] }>> {
    return Promise.resolve(new Map());
  }
}

class FakeTokens implements CartTokens {
  private counter = 0;
  issue() {
    const token = `token-${++this.counter}`;
    return { token, hash: this.hash(token) };
  }
  hash(token: string): string {
    return `hash:${token}`;
  }
}

const ubigeos: UbigeoDirectory = {
  find: async (code) =>
    code === '150122' ? { code, department: 'LIMA', province: 'LIMA', district: 'MIRAFLORES' } : null,
  departments: async () => [],
  provinces: async () => [],
  districts: async () => [],
};

/** Lima: estándar S/ 10 (S/ 0 desde S/ 300 de mercadería) y express S/ 20; fuera de Lima, sin cobertura. */
class FakeShipping implements CartShipping {
  readonly requests: QuoteRequest[] = [];

  async quote(request: QuoteRequest): Promise<ShippingQuote> {
    this.requests.push(request);
    if (!request.ubigeoCode.startsWith('15')) return { zone: null, options: [] };
    const option = (methodId: string, methodCode: string, priceCents: number) => ({
      methodId,
      methodCode,
      name: methodCode,
      kind: 'home_delivery' as const,
      description: null,
      priceCents,
      delivery: { from: '2026-12-16', to: '2026-12-17' },
    });
    return {
      zone: { id: 'z-lima', code: 'LIMA', name: 'Lima' },
      options: [
        option('m-standard', 'standard', request.parcel.merchandiseCents >= 30000 ? 0 : 1000),
        option('m-express', 'express', 2000),
      ],
    };
  }
}

function setup() {
  const clock = new FixedClock(new Date('2026-12-14T15:00:00Z'));
  let counter = 0;
  const ids: IdGenerator = { next: () => `id-${++counter}` };
  const carts = new InMemoryCarts();
  const catalog = new FakeCatalog();
  const promotions = new FakePromotions();
  const evaluator = new PromotionEvaluator(promotions as unknown as PromotionQueries);
  const shipping = new FakeShipping();
  const access = new CartAccess(
    carts,
    catalog,
    taxRates,
    new FakeTokens(),
    evaluator,
    shipping,
    ubigeos,
    ids,
  );
  return {
    clock,
    carts,
    catalog,
    promotions,
    applyCoupon: new ApplyCartCouponHandler(access, carts, clock),
    removeCoupon: new RemoveCartCouponHandler(access, carts, clock),
    get: new GetCartHandler(access, clock),
    add: new AddCartItemHandler(access, carts, catalog, clock),
    change: new ChangeCartLineHandler(access, carts, catalog, clock),
    clear: new ClearCartHandler(access, carts, clock),
    merge: new MergeGuestCartHandler(access, carts, catalog, clock),
    purge: new PurgeGuestCartsHandler(carts, clock),
    shipping,
    chooseShipping: new ChooseCartShippingHandler(access, carts, ubigeos, clock),
    clearShipping: new ClearCartShippingHandler(access, carts, clock),
  };
}

const guest = (token: string | null): CartIdentity => ({ kind: 'guest', token });
const customer: CartIdentity = { kind: 'customer', customerId: 'customer-1' };

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`Se esperaba ok: ${result.error.code}`);
  return result.value;
}

function code<T>(result: Result<T, DomainError>): string | undefined {
  return result.ok ? undefined : result.error.code;
}

describe('cart application', () => {
  it('sin carrito devuelve una vista vacía; el primer producto crea el carrito con token nuevo', async () => {
    const t = setup();
    t.catalog.set('v1');
    expect(await t.get.execute(new GetCartQuery(guest(null)))).toMatchObject({
      id: null,
      lines: [],
      checkoutReady: false,
      igvRateBasisPoints: 1800,
    });

    // Un token desconocido no se adopta: se emite otro.
    const created: CartMutation = value(
      await t.add.execute(new AddCartItemCommand(guest('inventado'), 'v1', 2)),
    );
    expect(created.cartToken).toBe('token-1');
    expect(created.cart.lines).toEqual([
      expect.objectContaining({
        variantId: 'v1',
        sku: 'V1',
        quantity: 2,
        unitPriceCents: 5900,
        lineTotalCents: 11800,
      }),
    ]);
    expect(created.cart.totals).toMatchObject({ subtotalCents: 11800, taxableCents: 10000, igvCents: 1800 });

    const again = value(await t.add.execute(new AddCartItemCommand(guest('token-1'), 'v1', 1)));
    expect(again.cartToken).toBeNull();
    expect(again.cart.lines[0]!.quantity).toBe(3);
    expect((await t.get.execute(new GetCartQuery(guest('token-1')))).id).toBe(created.cart.id);
  });

  it('no agrega lo que no se vende ni más que el stock conocido', async () => {
    const t = setup();
    t.catalog.set('v1', { availableQuantity: 2 });
    t.catalog.set('v2', { sellable: false });
    expect(code(await t.add.execute(new AddCartItemCommand(customer, 'nope', 1)))).toBe(
      'cart.variant_unavailable',
    );
    expect(code(await t.add.execute(new AddCartItemCommand(customer, 'v2', 1)))).toBe(
      'cart.variant_unavailable',
    );
    value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 2)));
    expect(code(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)))).toBe(
      'cart.insufficient_stock',
    );
    expect(code(await t.add.execute(new AddCartItemCommand(customer, 'v1', 0)))).toBe(
      'cart.invalid_quantity',
    );
    // Nada se guardó por los intentos fallidos salvo el carrito del cliente.
    expect(t.carts.rows.size).toBe(1);
  });

  it('cambia, guarda para después, devuelve y quita líneas', async () => {
    const t = setup();
    t.catalog.set('v1', { availableQuantity: 5 });
    const added = value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));
    const lineId = added.cart.lines[0]!.id;
    const change = (
      operation: ConstructorParameters<typeof ChangeCartLineCommand>[2],
      identity: CartIdentity = customer,
    ) => t.change.execute(new ChangeCartLineCommand(identity, lineId, operation));

    expect(value(await change({ kind: 'set_quantity', quantity: 4 })).cart.lines[0]!.quantity).toBe(4);
    expect(code(await change({ kind: 'set_quantity', quantity: 6 }))).toBe('cart.insufficient_stock');

    const saved = value(await change({ kind: 'save_for_later' }));
    expect(saved.cart.lines).toEqual([]);
    expect(saved.cart.savedForLater).toHaveLength(1);
    expect(saved.cart.totals.subtotalCents).toBe(0);

    t.catalog.set('v1', { priceCents: 4900, availableQuantity: 5 });
    const back = value(await change({ kind: 'move_to_cart' }));
    expect(back.cart.lines[0]).toMatchObject({ quantity: 4, unitPriceCents: 4900, issues: [] });

    // Bajar la cantidad de algo que dejó de venderse sí se puede; subirla no.
    t.catalog.set('v1', { sellable: false });
    expect(code(await change({ kind: 'set_quantity', quantity: 5 }))).toBe('cart.variant_unavailable');
    const lowered = value(await change({ kind: 'set_quantity', quantity: 2 }));
    expect(lowered.cart.lines[0]).toMatchObject({ quantity: 2, issues: [{ code: 'unavailable' }] });
    expect(lowered.cart.checkoutReady).toBe(false);

    const removed = value(await change({ kind: 'remove' }));
    expect(removed.cart.lines).toEqual([]);
    expect(code(await change({ kind: 'remove' }))).toBe('cart.line_not_found');
    expect(code(await change({ kind: 'remove' }, guest(null)))).toBe('cart.line_not_found');
  });

  it('no devuelve al carrito lo que ya no se vende', async () => {
    const t = setup();
    t.catalog.set('v1');
    const added = value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));
    const lineId = added.cart.lines[0]!.id;
    value(await t.change.execute(new ChangeCartLineCommand(customer, lineId, { kind: 'save_for_later' })));
    t.catalog.offersById.delete('v1');
    expect(
      code(await t.change.execute(new ChangeCartLineCommand(customer, lineId, { kind: 'move_to_cart' }))),
    ).toBe('cart.variant_unavailable');
    // La vista muestra la línea guardada aunque la variante ya no exista.
    expect((await t.get.execute(new GetCartQuery(customer))).savedForLater[0]).toMatchObject({
      sku: null,
      unitPriceCents: null,
      issues: [{ code: 'unavailable' }],
    });
  });

  it('bajar la cantidad de una variante que ya no existe usa las reglas por defecto', async () => {
    const t = setup();
    t.catalog.set('v1', { rules: { min: 1, max: null, step: 2 } });
    const added = value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 4)));
    t.catalog.offersById.delete('v1');
    const lowered = value(
      await t.change.execute(
        new ChangeCartLineCommand(customer, added.cart.lines[0]!.id, { kind: 'set_quantity', quantity: 3 }),
      ),
    );
    expect(lowered.cart.lines[0]).toMatchObject({ quantity: 3, issues: [{ code: 'unavailable' }] });
  });

  it('si otra petición convirtió o fusionó el carrito entre la lectura y la escritura, no lo toca', async () => {
    const t = setup();
    t.catalog.set('v1');
    const mine = value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));
    const guestCart = value(await t.add.execute(new AddCartItemCommand(guest(null), 'v1', 1)));
    t.carts.staleReads = true;
    for (const id of [mine.cart.id!, guestCart.cart.id!]) {
      t.carts.rows.set(id, { ...t.carts.rows.get(id)!, status: 'converted' });
    }
    expect(code(await t.clear.execute(new ClearCartCommand(customer)))).toBe('cart.not_active');
    expect(
      code(await t.chooseShipping.execute(new ChooseCartShippingCommand(customer, '150122', null))),
    ).toBe('cart.not_active');
    const converted = t.carts.rows.get(mine.cart.id!)!;
    t.carts.rows.set(mine.cart.id!, { ...converted, shipping: { ubigeoCode: '150122', methodId: null } });
    expect(code(await t.clearShipping.execute(new ClearCartShippingCommand(customer)))).toBe(
      'cart.not_active',
    );
    expect(code(await t.merge.execute(new MergeGuestCartCommand('customer-1', guestCart.cartToken!)))).toBe(
      'cart.not_active',
    );
    t.carts.rows.delete(mine.cart.id!);
    expect(code(await t.merge.execute(new MergeGuestCartCommand('customer-1', guestCart.cartToken!)))).toBe(
      'cart.not_active',
    );
  });

  it('vaciar conserva lo guardado y sin carrito no falla', async () => {
    const t = setup();
    t.catalog.set('v1');
    t.catalog.set('v2');
    expect(value(await t.clear.execute(new ClearCartCommand(customer))).cart.id).toBeNull();
    value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));
    const second = value(await t.add.execute(new AddCartItemCommand(customer, 'v2', 1)));
    value(
      await t.change.execute(
        new ChangeCartLineCommand(customer, second.cart.lines[1]!.id, { kind: 'save_for_later' }),
      ),
    );
    const cleared = value(await t.clear.execute(new ClearCartCommand(customer)));
    expect(cleared.cart.lines).toEqual([]);
    expect(cleared.cart.savedForLater).toHaveLength(1);
  });

  it('fusiona el carrito del invitado al iniciar sesión, con tope', async () => {
    const t = setup();
    t.catalog.set('v1', { rules: { min: 1, max: 3, step: 1 } });
    t.catalog.set('v2');
    value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 2)));
    const guestCart = value(await t.add.execute(new AddCartItemCommand(guest(null), 'v1', 2)));
    value(await t.add.execute(new AddCartItemCommand(guest(guestCart.cartToken), 'v2', 1)));

    const merged = value(
      await t.merge.execute(new MergeGuestCartCommand('customer-1', guestCart.cartToken!)),
    );
    expect(merged.merge).toEqual({ cappedVariantIds: ['v1'], skippedVariantIds: [] });
    expect(merged.cart.lines.map((line) => [line.variantId, line.quantity])).toEqual([
      ['v1', 3],
      ['v2', 1],
    ]);
    // El invitado quedó fusionado: su token ya no da carrito y repetir no duplica.
    expect((await t.get.execute(new GetCartQuery(guest(guestCart.cartToken)))).id).toBeNull();
    const repeated = value(
      await t.merge.execute(new MergeGuestCartCommand('customer-1', guestCart.cartToken!)),
    );
    expect(repeated.cart.lines.map((line) => line.quantity)).toEqual([3, 1]);
  });

  it('el cliente sin carrito adopta el del invitado', async () => {
    const t = setup();
    t.catalog.set('v1');
    const guestCart = value(await t.add.execute(new AddCartItemCommand(guest(null), 'v1', 1)));
    const merged = value(
      await t.merge.execute(new MergeGuestCartCommand('customer-1', guestCart.cartToken!)),
    );
    expect(merged.cart.id).toBe(guestCart.cart.id);
    expect((await t.get.execute(new GetCartQuery(customer))).lines).toHaveLength(1);
    expect((await t.get.execute(new GetCartQuery(guest(guestCart.cartToken)))).id).toBeNull();
  });

  it('el carrito de invitado vence a los 30 días y la purga lo borra', async () => {
    const t = setup();
    t.catalog.set('v1');
    const guestCart = value(await t.add.execute(new AddCartItemCommand(guest(null), 'v1', 1)));
    value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));

    t.clock.advanceMs(31 * 86_400_000);
    expect((await t.get.execute(new GetCartQuery(guest(guestCart.cartToken)))).id).toBeNull();
    // Un carrito vencido no se fusiona.
    const merged = value(
      await t.merge.execute(new MergeGuestCartCommand('customer-1', guestCart.cartToken!)),
    );
    expect(merged.cart.lines[0]!.quantity).toBe(1);

    expect(await t.purge.execute(new PurgeGuestCartsCommand())).toEqual({ deleted: 1 });
    expect(t.carts.rows.size).toBe(1);
  });

  it('un cupón válido descuenta, prorratea y el IGV se desglosa sobre lo que se paga', async () => {
    const t = setup();
    t.catalog.set('v1');
    t.catalog.set('v2', { priceCents: 2950 });
    t.promotions.add({ publicName: '10 % en todo' }, 'DIEZ');
    const created = value(await t.add.execute(new AddCartItemCommand(guest(null), 'v1', 1)));
    const token = created.cartToken!;
    await t.add.execute(new AddCartItemCommand(guest(token), 'v2', 2));

    const applied = value(await t.applyCoupon.execute(new ApplyCartCouponCommand(guest(token), ' diez ')));
    expect(applied.cart.coupons).toEqual([
      { code: 'DIEZ', status: 'applied', reason: null, message: null, details: null },
    ]);
    expect(applied.cart.promotions).toEqual([
      {
        promotionId: 'promo-1',
        name: '10 % en todo',
        promotionClass: 'order',
        couponCode: 'DIEZ',
        discountCents: 1180,
      },
    ]);
    expect(applied.cart.lines.map((line) => [line.discountCents, line.netTotalCents])).toEqual([
      [590, 5310],
      [590, 5310],
    ]);
    expect(applied.cart.lines[0]!.discounts).toEqual([
      { promotionId: 'promo-1', name: '10 % en todo', couponCode: 'DIEZ', amountCents: 590 },
    ]);
    expect(applied.cart.totals).toMatchObject({
      subtotalCents: 11800,
      discountCents: 1180,
      totalCents: 10620,
      taxableCents: 9000,
      igvCents: 1620,
    });
    // Repetirlo no duplica; quitarlo vuelve al precio completo.
    value(await t.applyCoupon.execute(new ApplyCartCouponCommand(guest(token), 'DIEZ')));
    const removed = value(await t.removeCoupon.execute(new RemoveCartCouponCommand(guest(token), 'diez')));
    expect(removed.cart.coupons).toEqual([]);
    expect(removed.cart.totals.discountCents).toBe(0);
  });

  it('un código que no existe responde 422 y no se guarda; uno sin mínimo se guarda sin aplicar', async () => {
    const t = setup();
    t.catalog.set('v1');
    t.promotions.add(
      {
        action: { type: 'amount_off_order', amountCents: 3000 },
        conditions: [{ type: 'min_subtotal', amountCents: 20000 }],
      },
      'GASTA200',
    );
    const unknown = await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'NOEXISTE'));
    expect(!unknown.ok && unknown.error.code).toBe('promotions.code_not_found');
    const badFormat = await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, '¡!'));
    expect(!badFormat.ok && badFormat.error.code).toBe('promotions.code_not_found');
    expect(t.carts.rows.size).toBe(0);

    await t.add.execute(new AddCartItemCommand(customer, 'v1', 1));
    const pending = value(await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'GASTA200')));
    expect(pending.cart.coupons[0]).toMatchObject({
      status: 'not_applied',
      reason: 'promotions.minimum_not_reached',
      message: 'Requiere una compra mínima de S/ 200.00 (te faltan S/ 141.00)',
    });
    const enough = value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 3)));
    expect(enough.cart.coupons[0]!.status).toBe('applied');
    expect(enough.cart.totals.discountCents).toBe(3000);
  });

  it('solo un cupón de pedido a la vez y avisos de las automáticas', async () => {
    const t = setup();
    t.catalog.set('v1');
    t.promotions.add({ combinesWithOrder: true }, 'UNO');
    t.promotions.add({ action: { type: 'amount_off_order', amountCents: 500 } }, 'DOS');
    t.promotions.add({
      publicName: 'S/ 20 desde S/ 300',
      combinesWithOrder: true,
      action: { type: 'amount_off_order', amountCents: 2000 },
      conditions: [{ type: 'min_subtotal', amountCents: 30000 }],
    });
    await t.add.execute(new AddCartItemCommand(customer, 'v1', 1));
    const first = value(await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'UNO')));
    expect(first.cart.promotionHints).toEqual([
      expect.objectContaining({ name: 'S/ 20 desde S/ 300', missingCents: 24100 }),
    ]);
    const second = await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'DOS'));
    expect(!second.ok && second.error).toMatchObject({
      code: 'promotions.one_order_coupon',
      message: 'Solo puedes usar un cupón de descuento por pedido: quita UNO para usar este',
    });
    const missing = await t.removeCoupon.execute(new RemoveCartCouponCommand(customer, 'DOS'));
    expect(!missing.ok && missing.error.code).toBe('cart.coupon_not_found');
    const noCart = await t.removeCoupon.execute(new RemoveCartCouponCommand(guest(null), 'UNO'));
    expect(!noCart.ok && noCart.error.code).toBe('cart.coupon_not_found');
  });

  it('la fusión conserva los códigos del invitado', async () => {
    const t = setup();
    t.catalog.set('v1');
    t.promotions.add({}, 'DIEZ');
    const created = value(await t.add.execute(new AddCartItemCommand(guest(null), 'v1', 1)));
    value(await t.applyCoupon.execute(new ApplyCartCouponCommand(guest(created.cartToken), 'DIEZ')));
    await t.add.execute(new AddCartItemCommand(customer, 'v1', 1));
    const merged = value(await t.merge.execute(new MergeGuestCartCommand('customer-1', created.cartToken!)));
    expect(merged.cart.coupons.map((coupon) => [coupon.code, coupon.status])).toEqual([['DIEZ', 'applied']]);
  });

  it('límite de códigos, promoción que aún no empieza y quitar un código mal escrito', async () => {
    const t = setup();
    t.catalog.set('v1');
    t.promotions.add({ startsAt: new Date('2026-12-20T05:00:00Z') }, 'PRONTO');
    ['A10', 'B20', 'C30'].forEach((code) =>
      t.promotions.add({ promotionClass: 'product', action: { type: 'percentage_off', percent: 5 } }, code),
    );
    await t.add.execute(new AddCartItemCommand(customer, 'v1', 1));
    const early = await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'PRONTO'));
    expect(!early.ok && early.error).toMatchObject({
      code: 'promotions.not_started',
      message: 'El código es válido desde el 20/12/2026',
      details: { startsAt: '2026-12-20T05:00:00.000Z' },
    });
    for (const code of ['A10', 'B20', 'C30']) {
      value(await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, code)));
    }
    const fourth = await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'PRONTO'));
    expect(!fourth.ok && fourth.error.code).toBe('cart.too_many_coupons');
    const typo = await t.removeCoupon.execute(new RemoveCartCouponCommand(customer, '¡!'));
    expect(!typo.ok && typo.error.code).toBe('cart.coupon_not_found');
  });

  it('cotiza el envío al distrito elegido, aplica el envío gratis y lo suma al total con su IGV', async () => {
    const t = setup();
    t.catalog.set('v1', { priceCents: 11800, weightGrams: 500 });
    t.promotions.add({
      code: 'ENVIO-GRATIS',
      publicName: 'Envío gratis',
      promotionClass: 'shipping',
      action: { type: 'free_shipping', methodCodes: ['standard'] },
      conditions: [{ type: 'min_subtotal', amountCents: 20000 }],
      eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: ['15'] },
    });
    const unknown = await t.chooseShipping.execute(new ChooseCartShippingCommand(customer, '999999', null));
    expect(!unknown.ok && unknown.error.code).toBe('cart.ubigeo_not_found');

    value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));
    const chosen = value(
      await t.chooseShipping.execute(new ChooseCartShippingCommand(customer, '150122', null)),
    );
    expect(t.shipping.requests.at(-1)).toMatchObject({
      ubigeoCode: '150122',
      parcel: { weightGrams: 500, merchandiseCents: 11800 },
    });
    expect(chosen.cart.shipping).toMatchObject({
      ubigeo: { district: 'MIRAFLORES' },
      covered: true,
      selectedMethodId: 'm-standard',
      options: [
        { methodCode: 'standard', priceCents: 1000, discountCents: 0, finalPriceCents: 1000 },
        { methodCode: 'express', priceCents: 2000, finalPriceCents: 2000 },
      ],
    });
    // 118 + 10 de envío; IGV: 18 + 1.53 (envío gravado: base 8.47).
    expect(chosen.cart.totals).toMatchObject({
      shippingCents: 1000,
      totalCents: 12800,
      taxableCents: 10847,
      igvCents: 1953,
    });
    expect(chosen.cart.promotionHints.map((hint) => hint.message)).toEqual([
      'Te faltan S/ 82.00 para obtener Envío gratis',
    ]);

    // Con el mínimo: el estándar queda gratis y es el que se elige.
    const two = value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));
    expect(two.cart.shipping?.options.map((o) => [o.methodCode, o.finalPriceCents, o.promotionId])).toEqual([
      ['standard', 0, 'promo-1'],
      ['express', 2000, null],
    ]);
    expect(two.cart.totals).toMatchObject({ shippingCents: 0, totalCents: 23600 });
    expect(two.cart.promotions).toEqual([
      {
        promotionId: 'promo-1',
        name: 'Envío gratis',
        promotionClass: 'shipping',
        couponCode: null,
        discountCents: 1000,
      },
    ]);
    expect(t.shipping.requests.at(-1)?.parcel).toEqual({ weightGrams: 1000, merchandiseCents: 23600 });

    // El cliente prefiere express: se respeta y paga su precio.
    const express = value(
      await t.chooseShipping.execute(new ChooseCartShippingCommand(customer, '150122', 'EXPRESS')),
    );
    expect(express.cart.shipping?.selectedMethodId).toBe('m-express');
    expect(express.cart.totals.shippingCents).toBe(2000);
    expect(express.cart.promotions).toEqual([]);
    const unavailable = await t.chooseShipping.execute(
      new ChooseCartShippingCommand(customer, '150122', 'drone'),
    );
    expect(!unavailable.ok && unavailable.error.code).toBe('cart.shipping_method_unavailable');

    const cleared = value(await t.clearShipping.execute(new ClearCartShippingCommand(customer)));
    expect(cleared.cart.shipping).toBeNull();
    expect(cleared.cart.totals).toMatchObject({ shippingCents: null, totalCents: 23600 });
    const again = value(await t.clearShipping.execute(new ClearCartShippingCommand(customer)));
    expect(again.cart.shipping).toBeNull();
  });

  it('un cupón de envío necesita destino; fuera de cobertura no hay opciones y el peso desconocido se informa', async () => {
    const t = setup();
    t.catalog.set('v1');
    t.promotions.add(
      {
        promotionClass: 'shipping',
        action: { type: 'amount_off_shipping', amountCents: 500, methodCodes: [] },
      },
      'ENVIO5',
    );
    t.promotions.add(
      { promotionClass: 'shipping', action: { type: 'free_shipping', methodCodes: [] } },
      'ENVIOFREE',
    );
    value(await t.add.execute(new AddCartItemCommand(customer, 'v1', 1)));
    const pending = value(await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'ENVIO5')));
    expect(pending.cart.coupons).toEqual([
      expect.objectContaining({
        code: 'ENVIO5',
        status: 'not_applied',
        reason: 'promotions.shipping_not_selected',
      }),
    ]);
    const second = await t.applyCoupon.execute(new ApplyCartCouponCommand(customer, 'ENVIOFREE'));
    expect(!second.ok && second.error.code).toBe('promotions.one_shipping_coupon');

    const lima = value(
      await t.chooseShipping.execute(new ChooseCartShippingCommand(customer, '150122', null)),
    );
    expect(lima.cart.coupons[0]?.status).toBe('applied');
    expect(lima.cart.totals.shippingCents).toBe(500);
    expect(t.shipping.requests.at(-1)?.parcel.weightGrams).toBeNull();

    const guestCart = value(
      await t.chooseShipping.execute(new ChooseCartShippingCommand(guest(null), '150122', null)),
    );
    expect(guestCart.cartToken).not.toBeNull();
    expect(guestCart.cart.totals.shippingCents).toBeNull();
    const merged = value(
      await t.merge.execute(new MergeGuestCartCommand('customer-1', guestCart.cartToken!)),
    );
    expect(merged.cart.shipping?.ubigeo.code).toBe('150122');
  });
});

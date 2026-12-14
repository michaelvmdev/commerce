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
import { type CartCatalog, type CartTokens, type TaxRates } from './ports';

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

function setup() {
  const clock = new FixedClock(new Date('2026-12-14T15:00:00Z'));
  let counter = 0;
  const ids: IdGenerator = { next: () => `id-${++counter}` };
  const carts = new InMemoryCarts();
  const catalog = new FakeCatalog();
  const access = new CartAccess(carts, catalog, taxRates, new FakeTokens(), ids);
  return {
    clock,
    carts,
    catalog,
    get: new GetCartHandler(access, clock),
    add: new AddCartItemHandler(access, carts, catalog, clock),
    change: new ChangeCartLineHandler(access, carts, catalog, clock),
    clear: new ClearCartHandler(access, carts, clock),
    merge: new MergeGuestCartHandler(access, carts, catalog, clock),
    purge: new PurgeGuestCartsHandler(carts, clock),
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
});

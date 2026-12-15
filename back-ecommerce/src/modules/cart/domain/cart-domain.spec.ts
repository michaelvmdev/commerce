import { type DomainError, type Result } from '@commerce/kernel';
import {
  Cart,
  CART_LIMITS,
  capQuantity,
  type CartLineProps,
  DEFAULT_QUANTITY_RULES,
  type QuantityRules,
} from './cart';
import { priceCart, sellablePrice, type VariantOffer } from './cart-pricing';

const NOW = new Date('2026-12-14T15:00:00Z');
const LATER = new Date('2026-12-14T16:00:00Z');
const RULES = DEFAULT_QUANTITY_RULES;

let sequence = 0;
const nextId = () => `line-${++sequence}`;

function guestCart(id = 'cart-guest'): Cart {
  return Cart.createForGuest({ id, tokenHash: 'h'.repeat(64), now: NOW });
}

function customerCart(id = 'cart-customer'): Cart {
  return Cart.createForCustomer({ id, customerId: 'customer-1', now: NOW });
}

function add(cart: Cart, variantId: string, quantity: number, rules: QuantityRules = RULES, price = 4990) {
  return cart.addItem({ lineId: nextId(), variantId, quantity, unitPriceCents: price, rules, now: LATER });
}

function errorCode<T>(result: Result<T, DomainError>): string | undefined {
  return result.ok ? undefined : result.error.code;
}

function offer(variantId: string, overrides: Partial<VariantOffer> = {}): VariantOffer {
  return {
    variantId,
    productId: `product-${variantId}`,
    sku: variantId.toUpperCase(),
    productTitle: 'Polo',
    variantTitle: null,
    slug: 'polo',
    imageUrl: null,
    options: [],
    sellable: true,
    priceCents: 4990,
    compareAtPriceCents: null,
    taxCategory: 'gravado',
    rules: RULES,
    availableQuantity: null,
    allowBackorder: false,
    weightGrams: null,
    ...overrides,
  };
}

describe('Cart', () => {
  it('nace activo, vacío y con la actividad al crearse', () => {
    const cart = guestCart();
    expect(cart.status).toBe('active');
    expect(cart.lines).toEqual([]);
    expect(cart.snapshot()).toMatchObject({ tokenHash: 'h'.repeat(64), customerId: null, version: 0 });
    expect(customerCart().customerId).toBe('customer-1');
  });

  it('agregar la misma variante suma la cantidad y actualiza el precio visto', () => {
    const cart = guestCart();
    expect(add(cart, 'v1', 2).ok).toBe(true);
    const again = add(cart, 'v1', 1, RULES, 3990);
    expect(again.ok && again.value.quantity).toBe(3);
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]).toMatchObject({ quantity: 3, unitPriceSnapshotCents: 3990, source: 'manual' });
    expect(cart.snapshot().lastActivityAt).toEqual(LATER);
  });

  it('valida la cantidad con las reglas de la variante', () => {
    const cart = guestCart();
    expect(errorCode(add(cart, 'v1', 0))).toBe('cart.invalid_quantity');
    expect(errorCode(add(cart, 'v1', 1.5))).toBe('cart.invalid_quantity');
    expect(errorCode(add(cart, 'v1', 1, { min: 2, max: null, step: 1 }))).toBe('cart.quantity_below_min');
    expect(errorCode(add(cart, 'v1', 4, { min: 1, max: 3, step: 1 }))).toBe('cart.quantity_above_max');
    expect(errorCode(add(cart, 'v1', 100))).toBe('cart.quantity_above_max');
    expect(errorCode(add(cart, 'v1', 7, { min: 6, max: null, step: 6 }))).toBe('cart.quantity_step');
    expect(add(cart, 'v1', 3, { min: 1, max: 3, step: 1 }).ok).toBe(true);
    // La suma también respeta el máximo.
    expect(errorCode(add(cart, 'v1', 1, { min: 1, max: 3, step: 1 }))).toBe('cart.quantity_above_max');
  });

  it('limita la cantidad de líneas distintas', () => {
    const cart = guestCart();
    for (let index = 0; index < CART_LIMITS.lines; index++) expect(add(cart, `v${index}`, 1).ok).toBe(true);
    expect(errorCode(add(cart, 'otra', 1))).toBe('cart.too_many_lines');
    expect(add(cart, 'v0', 1).ok).toBe(true);
  });

  it('cambia cantidades, quita con 0 y rechaza líneas ajenas o regalos', () => {
    const cart = guestCart();
    add(cart, 'v1', 2);
    const lineId = cart.lines[0]!.id;
    expect(cart.setQuantity(lineId, 5, RULES, LATER).ok).toBe(true);
    expect(cart.lines[0]!.quantity).toBe(5);
    expect(errorCode(cart.setQuantity(lineId, 3, { min: 1, max: null, step: 2 }, LATER))).toBe(
      'cart.quantity_step',
    );
    expect(errorCode(cart.setQuantity('nope', 1, RULES, LATER))).toBe('cart.line_not_found');
    expect(cart.setQuantity(lineId, 0, RULES, LATER).ok).toBe(true);
    expect(cart.lines).toEqual([]);

    const gift: CartLineProps = {
      id: 'gift',
      variantId: 'v9',
      quantity: 1,
      unitPriceSnapshotCents: 0,
      savedForLater: false,
      isGift: true,
      promotionId: 'promo',
      source: 'promotion_gift',
      addedAt: NOW,
    };
    const withGift = Cart.restore({ ...guestCart().snapshot(), lines: [gift] });
    expect(errorCode(withGift.removeLine('gift', LATER))).toBe('cart.gift_line_locked');
    expect(errorCode(withGift.saveForLater('gift', LATER))).toBe('cart.gift_line_locked');
    // Agregar la misma variante que un regalo crea una línea propia.
    expect(add(withGift, 'v9', 1).ok).toBe(true);
    expect(withGift.lines).toHaveLength(2);
  });

  it('guarda para después y devuelve al carrito sumando con tope', () => {
    const cart = guestCart();
    add(cart, 'v1', 2);
    const first = cart.lines[0]!.id;
    expect(cart.saveForLater(first, LATER).ok).toBe(true);
    expect(cart.saveForLater(first, LATER).ok).toBe(true); // idempotente
    expect(cart.activeLines).toHaveLength(0);
    expect(cart.savedLines).toHaveLength(1);

    // Otra línea de la misma variante se junta con la guardada.
    add(cart, 'v1', 3);
    const second = cart.activeLines[0]!.id;
    cart.saveForLater(second, LATER);
    expect(cart.savedLines).toEqual([expect.objectContaining({ id: first, quantity: 5 })]);

    // La cantidad de lo guardado solo respeta el tope general.
    expect(cart.setQuantity(first, 50, { min: 1, max: 2, step: 1 }, LATER).ok).toBe(true);
    expect(errorCode(cart.setQuantity(first, 100, RULES, LATER))).toBe('cart.quantity_above_max');

    add(cart, 'v1', 1);
    const rules = { min: 1, max: 10, step: 1 };
    expect(cart.moveToCart(first, { rules, unitPriceCents: 3990, now: LATER }).ok).toBe(true);
    expect(cart.savedLines).toHaveLength(0);
    expect(cart.activeLines).toEqual([
      expect.objectContaining({ quantity: 10, unitPriceSnapshotCents: 3990 }),
    ]);
    // Una línea que ya está en el carrito no se mueve de nuevo.
    expect(cart.moveToCart(cart.activeLines[0]!.id, { rules, unitPriceCents: 1, now: LATER }).ok).toBe(true);
  });

  it('mover al carrito valida las reglas y el espacio', () => {
    const cart = guestCart();
    add(cart, 'v1', 1);
    const saved = cart.lines[0]!.id;
    cart.saveForLater(saved, LATER);
    expect(
      errorCode(
        cart.moveToCart(saved, { rules: { min: 2, max: null, step: 1 }, unitPriceCents: 1, now: LATER }),
      ),
    ).toBe('cart.quantity_below_min');
    for (let index = 0; index < CART_LIMITS.lines; index++) add(cart, `v${index + 10}`, 1);
    expect(errorCode(cart.moveToCart(saved, { rules: RULES, unitPriceCents: 1, now: LATER }))).toBe(
      'cart.too_many_lines',
    );
  });

  it('limita lo guardado para después', () => {
    const lines: CartLineProps[] = Array.from({ length: CART_LIMITS.savedLines }, (_, index) => ({
      id: `s${index}`,
      variantId: `v${index}`,
      quantity: 1,
      unitPriceSnapshotCents: 100,
      savedForLater: true,
      isGift: false,
      promotionId: null,
      source: 'manual',
      addedAt: NOW,
    }));
    const cart = Cart.restore({ ...guestCart().snapshot(), lines });
    add(cart, 'nuevo', 1);
    expect(errorCode(cart.saveForLater(cart.activeLines[0]!.id, LATER))).toBe('cart.too_many_saved_lines');
  });

  it('vaciar conserva lo guardado para después', () => {
    const cart = guestCart();
    add(cart, 'v1', 1);
    add(cart, 'v2', 1);
    cart.saveForLater(cart.lines[1]!.id, LATER);
    expect(cart.clear(LATER).ok).toBe(true);
    expect(cart.lines).toEqual([expect.objectContaining({ variantId: 'v2', savedForLater: true })]);
  });

  it('un carrito que no está activo no se modifica', () => {
    const cart = Cart.restore({ ...guestCart().snapshot(), status: 'converted' });
    expect(errorCode(add(cart, 'v1', 1))).toBe('cart.not_active');
    expect(errorCode(cart.clear(LATER))).toBe('cart.not_active');
    expect(errorCode(cart.removeLine('x', LATER))).toBe('cart.not_active');
    expect(errorCode(cart.adoptBy('customer-1', LATER))).toBe('cart.not_active');
  });

  it('el carrito de invitado vence a los 30 días sin actividad; el del cliente no', () => {
    const limit = new Date(NOW.getTime() + CART_LIMITS.guestInactivityDays * 86_400_000);
    expect(guestCart().isExpiredAt(limit)).toBe(false);
    expect(guestCart().isExpiredAt(new Date(limit.getTime() + 1))).toBe(true);
    expect(customerCart().isExpiredAt(new Date(limit.getTime() + 1))).toBe(false);
  });

  it('el cliente sin carrito adopta el del invitado', () => {
    const cart = guestCart();
    expect(cart.adoptBy('customer-1', LATER).ok).toBe(true);
    expect(cart.snapshot()).toMatchObject({ customerId: 'customer-1', tokenHash: null });
    expect(errorCode(cart.adoptBy('customer-2', LATER))).toBe('cart.not_a_guest_cart');
  });

  describe('fusión al iniciar sesión', () => {
    it('suma con tope, agrega lo nuevo y deja el invitado fusionado', () => {
      const mine = customerCart();
      add(mine, 'v1', 2);
      add(mine, 'v2', 1);
      const guest = guestCart();
      add(guest, 'v1', 2);
      add(guest, 'v2', 5);
      add(guest, 'v3', 1);
      add(guest, 'v4', 1);
      guest.saveForLater(guest.lines[3]!.id, LATER);
      const rules = new Map<string, QuantityRules>([['v2', { min: 1, max: 4, step: 1 }]]);

      const merged = mine.mergeGuest(guest, { rules, newLineId: nextId, now: LATER });

      expect(merged.ok && merged.value).toEqual({ cappedVariantIds: ['v2'], skippedVariantIds: [] });
      expect(mine.activeLines.map((line) => [line.variantId, line.quantity])).toEqual([
        ['v1', 4],
        ['v2', 4],
        ['v3', 1],
      ]);
      expect(mine.savedLines.map((line) => line.variantId)).toEqual(['v4']);
      expect(guest.snapshot()).toMatchObject({ status: 'merged', mergedIntoCartId: mine.id });
      // Las líneas nuevas tienen id propio.
      expect(new Set(mine.lines.map((line) => line.id)).size).toBe(4);
    });

    it('respeta los múltiplos y omite lo que no entra', () => {
      const mine = customerCart();
      for (let index = 0; index < CART_LIMITS.lines; index++) add(mine, `v${index}`, 1);
      const guest = guestCart();
      add(guest, 'nuevo', 1);
      add(guest, 'v0', 1);
      const merged = mine.mergeGuest(guest, { rules: new Map(), newLineId: nextId, now: LATER });
      expect(merged.ok && merged.value.skippedVariantIds).toEqual(['nuevo']);
      expect(mine.activeLines.find((line) => line.variantId === 'v0')?.quantity).toBe(2);
      expect(capQuantity(100, { min: 6, max: null, step: 6 })).toBe(96);
    });

    it('solo fusiona un invitado activo y distinto', () => {
      const mine = customerCart();
      expect(
        errorCode(
          mine.mergeGuest(customerCart('other'), { rules: new Map(), newLineId: nextId, now: LATER }),
        ),
      ).toBe('cart.not_a_guest_cart');
      const merged = Cart.restore({ ...guestCart().snapshot(), status: 'merged' });
      expect(errorCode(mine.mergeGuest(merged, { rules: new Map(), newLineId: nextId, now: LATER }))).toBe(
        'cart.not_active',
      );
    });
  });
});

describe('Cart: cupones', () => {
  it('guarda códigos sin repetir, hasta el límite, y los quita', () => {
    const cart = guestCart();
    expect(cart.addCoupon('DIEZ', LATER).ok).toBe(true);
    expect(cart.addCoupon('DIEZ', LATER).ok).toBe(true);
    expect(cart.addCoupon('VEINTE', LATER).ok).toBe(true);
    expect(cart.addCoupon('TREINTA', LATER).ok).toBe(true);
    expect(cart.couponCodes).toEqual(['DIEZ', 'VEINTE', 'TREINTA']);
    expect(errorCode(cart.addCoupon('CUARENTA', LATER))).toBe('cart.too_many_coupons');
    expect(cart.removeCoupon('VEINTE', LATER).ok).toBe(true);
    expect(errorCode(cart.removeCoupon('VEINTE', LATER))).toBe('cart.coupon_not_found');
    expect(cart.couponCodes).toEqual(['DIEZ', 'TREINTA']);
    expect(cart.snapshot().lastActivityAt).toEqual(LATER);
  });

  it('un carrito que ya no está activo no acepta ni quita códigos', () => {
    const guest = guestCart();
    guest.addCoupon('DIEZ', NOW);
    customerCart().mergeGuest(guest, { rules: new Map(), newLineId: nextId, now: LATER });
    expect(errorCode(guest.addCoupon('OTRO', LATER))).toBe('cart.not_active');
    expect(errorCode(guest.removeCoupon('DIEZ', LATER))).toBe('cart.not_active');
  });

  it('la fusión suma los códigos del invitado sin repetir y respetando el límite', () => {
    const guest = guestCart();
    ['A10', 'B20', 'C30'].forEach((code) => guest.addCoupon(code, NOW));
    const customer = customerCart();
    ['B20', 'D40'].forEach((code) => customer.addCoupon(code, NOW));
    expect(customer.mergeGuest(guest, { rules: new Map(), newLineId: nextId, now: LATER }).ok).toBe(true);
    expect(customer.couponCodes).toEqual(['B20', 'D40', 'A10']);
  });
});

describe('priceCart', () => {
  it('aplica los descuentos de promociones por línea y desglosa el IGV sobre lo que se paga', () => {
    const cart = guestCart();
    add(cart, 'v1', 2, RULES, 5900);
    add(cart, 'v2', 1, RULES, 5900);
    const lines = cart.lines;
    const offers = new Map([
      ['v1', offer('v1', { priceCents: 5900 })],
      ['v2', offer('v2', { priceCents: 5900, taxCategory: 'exonerado' })],
    ]);
    const priced = priceCart(
      lines,
      offers,
      1800,
      new Map([
        [lines[0]!.id, 1180],
        [lines[1]!.id, 99999],
      ]),
    );
    expect(priced.lines.map((line) => [line.discountCents, line.netTotalCents])).toEqual([
      [1180, 10620],
      [5900, 0],
    ]);
    expect(priced.totals).toMatchObject({
      subtotalCents: 17700,
      discountCents: 7080,
      totalCents: 10620,
      taxableCents: 9000,
      igvCents: 1620,
      exoneratedCents: 0,
    });
  });

  function cartWith(...entries: [string, number, number?][]): CartLineProps[] {
    const cart = guestCart();
    for (const [variantId, quantity, price] of entries)
      add(cart, variantId, quantity, { min: 1, max: 99, step: 1 }, price);
    return [...cart.lines];
  }

  it('suma totales y desglosa el IGV por línea', () => {
    const lines = cartWith(['v1', 2, 5900], ['v2', 1, 1000], ['v3', 1, 500]);
    const offers = new Map([
      ['v1', offer('v1', { priceCents: 5900 })],
      ['v2', offer('v2', { priceCents: 1000, taxCategory: 'exonerado' })],
      ['v3', offer('v3', { priceCents: 500, taxCategory: 'inafecto' })],
    ]);
    const priced = priceCart(lines, offers, 1800);
    expect(priced.totals).toEqual({
      itemCount: 4,
      subtotalCents: 13300,
      discountCents: 0,
      shippingCents: null,
      totalCents: 13300,
      taxableCents: 10000,
      igvCents: 1800,
      exoneratedCents: 1000,
      unaffectedCents: 500,
    });
    expect(priced.lines[0]).toMatchObject({ unitPriceCents: 5900, lineTotalCents: 11800, issues: [] });
    expect(priced.checkoutReady).toBe(true);
    expect(priced.igvRateBasisPoints).toBe(1800);
  });

  it('marca lo que no se vende y lo deja fuera de los totales', () => {
    const lines = cartWith(['v1', 1], ['v2', 1], ['v3', 1], ['v4', 1]);
    const offers = new Map([
      ['v1', offer('v1')],
      ['v2', offer('v2', { sellable: false })],
      ['v3', offer('v3', { priceCents: null })],
    ]);
    const priced = priceCart(lines, offers, 1800);
    expect(priced.lines.map((line) => line.issues)).toEqual([
      [],
      [{ code: 'unavailable' }],
      [{ code: 'unavailable' }],
      [{ code: 'unavailable' }],
    ]);
    expect(priced.totals.subtotalCents).toBe(4990);
    expect(priced.checkoutReady).toBe(false);
  });

  it('avisa cambios de precio, reglas incumplidas y falta de stock', () => {
    const lines = cartWith(['v1', 3, 4990], ['v2', 5, 4990], ['v3', 3, 4990], ['v4', 2, 4990]);
    const offers = new Map([
      ['v1', offer('v1', { priceCents: 3990 })],
      ['v2', offer('v2', { rules: { min: 1, max: 4, step: 1 } })],
      ['v3', offer('v3', { rules: { min: 4, max: null, step: 2 } })],
      ['v4', offer('v4', { availableQuantity: 1 })],
    ]);
    const priced = priceCart(lines, offers, 1800);
    expect(priced.lines.map((line) => line.issues)).toEqual([
      [{ code: 'price_changed', previousCents: 4990, currentCents: 3990 }],
      [{ code: 'quantity_above_max', max: 4 }],
      [{ code: 'quantity_below_min', min: 4 }],
      [{ code: 'insufficient_stock', available: 1 }],
    ]);
    expect(priced.totals.subtotalCents).toBe(3 * 3990 + 5 * 4990 + 3 * 4990 + 2 * 4990);
    expect(priced.checkoutReady).toBe(false);
  });

  it('los múltiplos y la preventa: step avisa, backorder no limita', () => {
    const lines = cartWith(['v1', 3], ['v2', 5]);
    const offers = new Map([
      ['v1', offer('v1', { rules: { min: 1, max: null, step: 2 } })],
      ['v2', offer('v2', { availableQuantity: 0, allowBackorder: true })],
    ]);
    const priced = priceCart(lines, offers, 1800);
    expect(priced.lines.map((line) => line.issues)).toEqual([[{ code: 'quantity_step', step: 2 }], []]);
  });

  it('lo guardado para después se muestra con precio pero no suma ni bloquea', () => {
    const cart = guestCart();
    add(cart, 'v1', 1);
    add(cart, 'v2', 2);
    cart.saveForLater(cart.lines[1]!.id, LATER);
    const offers = new Map([
      ['v1', offer('v1')],
      ['v2', offer('v2', { priceCents: 1000, rules: { min: 5, max: null, step: 1 } })],
    ]);
    const priced = priceCart(cart.lines, offers, 1800);
    expect(priced.totals.subtotalCents).toBe(4990);
    expect(priced.savedForLater[0]).toMatchObject({
      unitPriceCents: 1000,
      issues: [{ code: 'price_changed', previousCents: 4990, currentCents: 1000 }],
    });
    expect(priced.checkoutReady).toBe(true);
  });

  it('un carrito vacío no está listo para el checkout', () => {
    expect(priceCart([], new Map(), 1800).checkoutReady).toBe(false);
  });

  it('sellablePrice: no vendible, sin precio o sin stock suficiente', () => {
    expect(errorCode(sellablePrice(null, 1))).toBe('cart.variant_unavailable');
    expect(errorCode(sellablePrice(offer('v1', { sellable: false }), 1))).toBe('cart.variant_unavailable');
    expect(errorCode(sellablePrice(offer('v1', { priceCents: null }), 1))).toBe('cart.variant_unavailable');
    const soldOut = sellablePrice(offer('v1', { availableQuantity: 0 }), 1);
    expect(!soldOut.ok && soldOut.error.message).toBe('Producto agotado');
    const few = sellablePrice(offer('v1', { availableQuantity: 2 }), 3);
    expect(!few.ok && few.error.details).toEqual({ available: 2 });
    expect(sellablePrice(offer('v1', { availableQuantity: 2 }), 2)).toEqual({ ok: true, value: 4990 });
    expect(sellablePrice(offer('v1', { availableQuantity: 0, allowBackorder: true }), 9).ok).toBe(true);
  });
});

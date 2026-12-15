import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Carrito de compras (doc 02): borrador de pedido sin compromiso legal ni de stock. Guarda
 * solo SKU, cantidad y el precio que el cliente vio al agregar; los precios, el IGV y los
 * totales se recalculan siempre en el servidor (`cart-pricing.ts`).
 */

export const CART_LIMITS = {
  /** Líneas en el carrito (sin contar las guardadas para después). */
  lines: 50,
  /** Líneas guardadas para después. */
  savedLines: 50,
  /** Tope por línea cuando la variante no define `maxPerOrder`. */
  quantityPerLine: 99,
  /** Un carrito de invitado sin actividad durante este plazo vence (y se borra, doc 17 §5). */
  guestInactivityDays: 30,
  /** Códigos de cupón ingresados (solo uno de clase pedido aplica: lo decide `promotions`). */
  coupons: 3,
} as const;

const DAY_MS = 86_400_000;

export type CartStatus = 'active' | 'converted' | 'abandoned' | 'merged' | 'expired';
export type CartLineSource = 'manual' | 'promotion_gift' | 'reorder' | 'shared_link';

/** Reglas de cantidad de la variante (`min_per_order`, `max_per_order`, `quantity_step`). */
export interface QuantityRules {
  readonly min: number;
  readonly max: number | null;
  readonly step: number;
}

export const DEFAULT_QUANTITY_RULES: QuantityRules = { min: 1, max: null, step: 1 };

export interface CartLineProps {
  readonly id: string;
  readonly variantId: string;
  readonly quantity: number;
  /** Precio unitario con IGV que el cliente vio al agregar (para avisar «el precio cambió»). */
  readonly unitPriceSnapshotCents: number;
  readonly savedForLater: boolean;
  /** Regalo de una promoción: el cliente no lo edita (lo gestiona el motor de promociones). */
  readonly isGift: boolean;
  readonly promotionId: string | null;
  readonly source: CartLineSource;
  readonly addedAt: Date;
}

/** Código de cupón ingresado (normalizado); si aplica o no se decide en cada recálculo. */
export interface CartCouponProps {
  readonly code: string;
  readonly addedAt: Date;
}

/**
 * Destino (distrito) y método para cotizar el envío desde el carrito (doc 04 §2.2: el total con
 * envío se ve antes del checkout). `methodId` null = el más barato que se ofrezca.
 */
export interface CartShippingProps {
  readonly ubigeoCode: string;
  readonly methodId: string | null;
}

export interface CartProps {
  readonly id: string;
  /** SHA-256 del token del invitado; null en un carrito de cliente. */
  readonly tokenHash: string | null;
  readonly customerId: string | null;
  readonly status: CartStatus;
  readonly lastActivityAt: Date;
  readonly mergedIntoCartId: string | null;
  readonly createdAt: Date;
  readonly version: number;
  readonly lines: readonly CartLineProps[];
  readonly coupons: readonly CartCouponProps[];
  readonly shipping: CartShippingProps | null;
}

/** Resultado de fusionar el carrito de invitado al iniciar sesión. */
export interface MergeReport {
  /** Variantes cuya cantidad sumada superaba el máximo y quedó en el tope. */
  readonly cappedVariantIds: readonly string[];
  /** Variantes que no entraron porque el carrito ya tenía el máximo de líneas. */
  readonly skippedVariantIds: readonly string[];
}

/** Máximo efectivo por línea: el de la variante, sin pasar el tope general. */
export function maxQuantity(rules: QuantityRules): number {
  return Math.min(rules.max ?? CART_LIMITS.quantityPerLine, CART_LIMITS.quantityPerLine);
}

const invalidQuantity = (quantity: number) =>
  DomainError.validation('cart.invalid_quantity', 'La cantidad debe ser un entero positivo', { quantity });

/** Problema de la cantidad frente a las reglas de la variante, o null si es válida. */
export function quantityProblem(quantity: number, rules: QuantityRules): DomainError | null {
  if (!Number.isInteger(quantity) || quantity < 1) return invalidQuantity(quantity);
  if (quantity < rules.min) {
    return DomainError.validation('cart.quantity_below_min', `La cantidad mínima es ${rules.min}`, {
      min: rules.min,
    });
  }
  const max = maxQuantity(rules);
  if (quantity > max) {
    return DomainError.validation('cart.quantity_above_max', `La cantidad máxima es ${max}`, { max });
  }
  if (quantity % rules.step !== 0) {
    return DomainError.validation('cart.quantity_step', `Se vende en múltiplos de ${rules.step}`, {
      step: rules.step,
    });
  }
  return null;
}

/** Recorta una cantidad al máximo de la variante respetando los múltiplos (fusión «sumar con tope»). */
export function capQuantity(quantity: number, rules: QuantityRules): number {
  const capped = Math.min(quantity, maxQuantity(rules));
  return capped - (capped % rules.step);
}

const notActive = () =>
  DomainError.conflict(
    'cart.not_active',
    'El carrito ya no está activo (se convirtió en pedido o se fusionó)',
  );
const lineNotFound = (lineId: string) =>
  DomainError.notFound('cart.line_not_found', 'La línea no existe en el carrito', { lineId });
const giftLocked = () =>
  DomainError.businessRule('cart.gift_line_locked', 'Los regalos de una promoción no se pueden modificar');
const tooManyLines = (max: number) =>
  DomainError.businessRule('cart.too_many_lines', `El carrito admite hasta ${max} productos distintos`, {
    max,
  });

export class Cart extends AggregateRoot {
  private constructor(private props: CartProps) {
    super(props.id);
  }

  static createForGuest(input: { id: string; tokenHash: string; now: Date }): Cart {
    return Cart.fresh(input.id, input.tokenHash, null, input.now);
  }

  static createForCustomer(input: { id: string; customerId: string; now: Date }): Cart {
    return Cart.fresh(input.id, null, input.customerId, input.now);
  }

  static restore(props: CartProps): Cart {
    return new Cart(props);
  }

  private static fresh(id: string, tokenHash: string | null, customerId: string | null, now: Date): Cart {
    return new Cart({
      id,
      tokenHash,
      customerId,
      status: 'active',
      lastActivityAt: now,
      mergedIntoCartId: null,
      createdAt: now,
      version: 0,
      lines: [],
      coupons: [],
      shipping: null,
    });
  }

  get customerId(): string | null {
    return this.props.customerId;
  }
  get status(): CartStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get lines(): readonly CartLineProps[] {
    return this.props.lines;
  }
  get activeLines(): readonly CartLineProps[] {
    return this.props.lines.filter((line) => !line.savedForLater);
  }
  get savedLines(): readonly CartLineProps[] {
    return this.props.lines.filter((line) => line.savedForLater);
  }
  get shipping(): CartShippingProps | null {
    return this.props.shipping;
  }
  /** En el orden en que se ingresaron. */
  get couponCodes(): readonly string[] {
    return this.props.coupons.map((coupon) => coupon.code);
  }

  snapshot(): CartProps {
    return this.props;
  }

  /** Un carrito de invitado vence tras 30 días sin actividad (los de clientes no vencen). */
  isExpiredAt(now: Date): boolean {
    return (
      this.props.customerId === null &&
      now.getTime() - this.props.lastActivityAt.getTime() > CART_LIMITS.guestInactivityDays * DAY_MS
    );
  }

  /**
   * Agrega una variante. Si ya está en el carrito suma la cantidad (y actualiza el precio visto);
   * la cantidad final debe cumplir las reglas de la variante.
   */
  addItem(input: {
    lineId: string;
    variantId: string;
    quantity: number;
    unitPriceCents: number;
    rules: QuantityRules;
    now: Date;
  }): Result<CartLineProps, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    if (!Number.isInteger(input.quantity) || input.quantity < 1) {
      return err(invalidQuantity(input.quantity));
    }
    const existing = this.activeLines.find((line) => line.variantId === input.variantId && !line.isGift);
    const total = (existing?.quantity ?? 0) + input.quantity;
    const problem = quantityProblem(total, input.rules);
    if (problem !== null) return err(problem);
    if (existing !== undefined) {
      const updated = { ...existing, quantity: total, unitPriceSnapshotCents: input.unitPriceCents };
      this.replaceLine(updated, input.now);
      return ok(updated);
    }
    if (this.activeLines.length >= CART_LIMITS.lines) return err(tooManyLines(CART_LIMITS.lines));
    const line: CartLineProps = {
      id: input.lineId,
      variantId: input.variantId,
      quantity: total,
      unitPriceSnapshotCents: input.unitPriceCents,
      savedForLater: false,
      isGift: false,
      promotionId: null,
      source: 'manual',
      addedAt: input.now,
    };
    this.setLines([...this.props.lines, line], input.now);
    return ok(line);
  }

  /** Cambia la cantidad de una línea del carrito; 0 la quita. */
  setQuantity(lineId: string, quantity: number, rules: QuantityRules, now: Date): Result<void, DomainError> {
    if (quantity === 0) return this.removeLine(lineId, now);
    const found = this.editableLine(lineId);
    if (!found.ok) return found;
    // Lo guardado para después no se compra: solo se valida el tope general.
    const problem = quantityProblem(quantity, found.value.savedForLater ? DEFAULT_QUANTITY_RULES : rules);
    if (problem !== null) return err(problem);
    this.replaceLine({ ...found.value, quantity }, now);
    return ok(undefined);
  }

  removeLine(lineId: string, now: Date): Result<void, DomainError> {
    const found = this.editableLine(lineId);
    if (!found.ok) return found;
    this.setLines(
      this.props.lines.filter((line) => line.id !== lineId),
      now,
    );
    return ok(undefined);
  }

  /** Mueve la línea a «guardado para después» (fuera de los totales). Idempotente. */
  saveForLater(lineId: string, now: Date): Result<void, DomainError> {
    const found = this.editableLine(lineId);
    if (!found.ok) return found;
    const line = found.value;
    if (line.savedForLater) return ok(undefined);
    const saved = this.savedLines.find((candidate) => candidate.variantId === line.variantId);
    if (saved !== undefined) {
      const quantity = Math.min(saved.quantity + line.quantity, CART_LIMITS.quantityPerLine);
      this.setLines(
        this.props.lines
          .filter((candidate) => candidate.id !== line.id)
          .map((candidate) => (candidate.id === saved.id ? { ...saved, quantity } : candidate)),
        now,
      );
      return ok(undefined);
    }
    if (this.savedLines.length >= CART_LIMITS.savedLines) {
      return err(
        DomainError.businessRule(
          'cart.too_many_saved_lines',
          `Puedes guardar hasta ${CART_LIMITS.savedLines} productos para después`,
          { max: CART_LIMITS.savedLines },
        ),
      );
    }
    this.replaceLine({ ...line, savedForLater: true }, now);
    return ok(undefined);
  }

  /**
   * Devuelve al carrito una línea guardada. Si la variante ya está en el carrito suma las
   * cantidades con tope; el precio visto pasa a ser el actual.
   */
  moveToCart(
    lineId: string,
    input: { rules: QuantityRules; unitPriceCents: number; now: Date },
  ): Result<void, DomainError> {
    const found = this.editableLine(lineId);
    if (!found.ok) return found;
    const line = found.value;
    if (!line.savedForLater) return ok(undefined);
    const existing = this.activeLines.find(
      (candidate) => candidate.variantId === line.variantId && !candidate.isGift,
    );
    const quantity = capQuantity((existing?.quantity ?? 0) + line.quantity, input.rules);
    const problem = quantityProblem(quantity, input.rules);
    if (problem !== null) return err(problem);
    if (existing === undefined && this.activeLines.length >= CART_LIMITS.lines) {
      return err(tooManyLines(CART_LIMITS.lines));
    }
    const moved: CartLineProps = {
      ...(existing ?? line),
      quantity,
      savedForLater: false,
      unitPriceSnapshotCents: input.unitPriceCents,
    };
    this.setLines(
      this.props.lines
        .filter((candidate) => candidate.id !== line.id || existing === undefined)
        .map((candidate) => (candidate.id === moved.id ? moved : candidate)),
      input.now,
    );
    return ok(undefined);
  }

  /** Vacía el carrito (conserva lo guardado para después y los regalos los recalcula promociones). */
  clear(now: Date): Result<void, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    this.setLines(
      this.props.lines.filter((line) => line.savedForLater),
      now,
    );
    return ok(undefined);
  }

  /** Guarda un código ya normalizado (repetirlo no hace nada). */
  addCoupon(code: string, now: Date): Result<void, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    if (this.props.coupons.some((coupon) => coupon.code === code)) return ok(undefined);
    if (this.props.coupons.length >= CART_LIMITS.coupons) {
      return err(
        DomainError.businessRule(
          'cart.too_many_coupons',
          `Puedes ingresar hasta ${CART_LIMITS.coupons} códigos; quita uno para agregar otro`,
          { max: CART_LIMITS.coupons },
        ),
      );
    }
    this.props = {
      ...this.props,
      coupons: [...this.props.coupons, { code, addedAt: now }],
      lastActivityAt: now,
    };
    return ok(undefined);
  }

  removeCoupon(code: string, now: Date): Result<void, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    if (!this.props.coupons.some((coupon) => coupon.code === code)) {
      return err(DomainError.notFound('cart.coupon_not_found', 'Ese código no está en tu carrito', { code }));
    }
    this.props = {
      ...this.props,
      coupons: this.props.coupons.filter((coupon) => coupon.code !== code),
      lastActivityAt: now,
    };
    return ok(undefined);
  }

  /** Elige el destino y, si quiere, el método (el módulo `shipping` valida que exista y cubra). */
  chooseShipping(selection: CartShippingProps, now: Date): Result<void, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    if (!/^\d{6}$/.test(selection.ubigeoCode)) {
      return err(DomainError.validation('cart.invalid_ubigeo', 'El Ubigeo del distrito tiene 6 dígitos'));
    }
    this.props = { ...this.props, shipping: { ...selection }, lastActivityAt: now };
    return ok(undefined);
  }

  clearShipping(now: Date): Result<void, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    this.props = { ...this.props, shipping: null, lastActivityAt: now };
    return ok(undefined);
  }

  /** El carrito de invitado pasa a ser del cliente que inició sesión (no tenía uno activo). */
  adoptBy(customerId: string, now: Date): Result<void, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    if (this.props.customerId !== null) {
      return err(DomainError.conflict('cart.not_a_guest_cart', 'El carrito ya pertenece a un cliente'));
    }
    this.props = { ...this.props, customerId, tokenHash: null, lastActivityAt: now };
    return ok(undefined);
  }

  /**
   * Fusión al iniciar sesión (doc 02 §2): cada línea del invitado se suma a la misma variante
   * del cliente **con tope** (máximo y múltiplos de la variante) o entra como línea nueva si
   * hay espacio. El carrito de invitado queda `merged`.
   */
  mergeGuest(
    guest: Cart,
    input: { rules: ReadonlyMap<string, QuantityRules>; newLineId: () => string; now: Date },
  ): Result<MergeReport, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    if (guest.props.status !== 'active') return err(notActive());
    if (guest.props.customerId !== null || guest.id === this.id) {
      return err(DomainError.conflict('cart.not_a_guest_cart', 'Solo se fusiona un carrito de invitado'));
    }
    const capped: string[] = [];
    const skipped: string[] = [];
    let lines = [...this.props.lines];
    for (const incoming of guest.props.lines.filter((line) => !line.isGift)) {
      const rules = input.rules.get(incoming.variantId) ?? DEFAULT_QUANTITY_RULES;
      const sameKind = lines.filter((line) => line.savedForLater === incoming.savedForLater && !line.isGift);
      const existing = sameKind.find((line) => line.variantId === incoming.variantId);
      const sum = (existing?.quantity ?? 0) + incoming.quantity;
      const quantity = incoming.savedForLater
        ? Math.min(sum, CART_LIMITS.quantityPerLine)
        : Math.max(capQuantity(sum, rules), existing?.quantity ?? 0);
      if (quantity < sum) capped.push(incoming.variantId);
      if (existing !== undefined) {
        lines = lines.map((line) => (line.id === existing.id ? { ...existing, quantity } : line));
        continue;
      }
      const limit = incoming.savedForLater ? CART_LIMITS.savedLines : CART_LIMITS.lines;
      if (sameKind.length >= limit || quantity < 1) {
        skipped.push(incoming.variantId);
        continue;
      }
      lines.push({ ...incoming, id: input.newLineId(), quantity, addedAt: input.now });
    }
    this.setLines(lines, input.now);
    // Los códigos del invitado se conservan mientras haya espacio (el recálculo decide si aplican).
    const coupons = [...this.props.coupons];
    for (const coupon of guest.props.coupons) {
      if (coupons.length >= CART_LIMITS.coupons) break;
      if (!coupons.some((existing) => existing.code === coupon.code)) coupons.push(coupon);
    }
    // El destino elegido como invitado se conserva si el cliente no tenía uno.
    this.props = { ...this.props, coupons, shipping: this.props.shipping ?? guest.props.shipping };
    guest.props = { ...guest.props, status: 'merged', mergedIntoCartId: this.id, lastActivityAt: input.now };
    return ok({ cappedVariantIds: capped, skippedVariantIds: skipped });
  }

  private assertActive(): Result<void, DomainError> {
    return this.props.status === 'active' ? ok(undefined) : err(notActive());
  }

  private editableLine(lineId: string): Result<CartLineProps, DomainError> {
    const active = this.assertActive();
    if (!active.ok) return active;
    const line = this.props.lines.find((candidate) => candidate.id === lineId);
    if (line === undefined) return err(lineNotFound(lineId));
    if (line.isGift) return err(giftLocked());
    return ok(line);
  }

  private replaceLine(updated: CartLineProps, now: Date): void {
    this.setLines(
      this.props.lines.map((line) => (line.id === updated.id ? updated : line)),
      now,
    );
  }

  private setLines(lines: readonly CartLineProps[], now: Date): void {
    this.props = { ...this.props, lines, lastActivityAt: now };
  }
}

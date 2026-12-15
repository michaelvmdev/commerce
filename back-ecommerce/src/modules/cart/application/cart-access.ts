import { Inject, Injectable } from '@nestjs/common';
import { type IdGenerator } from '@commerce/kernel';
import { ID_GENERATOR } from '../../../shared/application/tokens';
import { Cart, type QuantityRules } from '../domain/cart';
import {
  type CartTotals,
  type LineIssue,
  type PricedLine,
  priceCart,
  type TaxCategory,
} from '../domain/cart-pricing';
import { CART_REPOSITORY, type CartRepository } from '../domain/repositories';
import { type CouponOutcome } from '../../promotions/application/promotion-evaluator';
import { type EngineResult } from '../../promotions/domain/promotion-engine';
import {
  CART_CATALOG,
  CART_PROMOTIONS,
  CART_TOKENS,
  type CartCatalog,
  type CartPromotions,
  type CartTokens,
  TAX_RATES,
  type TaxRates,
} from './ports';

/**
 * Quién pide el carrito: un cliente autenticado (JWT) o un invitado con el token que el BFF
 * guarda en su cookie (`null` si todavía no tiene carrito).
 */
export type CartIdentity =
  | { readonly kind: 'customer'; readonly customerId: string }
  | { readonly kind: 'guest'; readonly token: string | null };

/** Descuento de una promoción en una línea (prorrateado: doc 03 §7). */
export interface LineDiscountView {
  readonly promotionId: string;
  readonly name: string;
  readonly couponCode: string | null;
  readonly amountCents: number;
}

export interface AppliedPromotionView {
  readonly promotionId: string;
  readonly name: string;
  readonly couponCode: string | null;
  readonly discountCents: number;
}

export interface PromotionHintView {
  readonly promotionId: string;
  readonly name: string;
  readonly missingCents: number;
  readonly message: string;
}

export interface CartLineView {
  readonly id: string;
  readonly variantId: string;
  readonly productId: string | null;
  readonly sku: string | null;
  readonly title: string | null;
  readonly variantTitle: string | null;
  readonly slug: string | null;
  readonly imageUrl: string | null;
  readonly options: readonly { readonly name: string; readonly value: string }[];
  readonly quantity: number;
  /** Precio vigente con IGV; null si la variante ya no se vende. */
  readonly unitPriceCents: number | null;
  readonly compareAtPriceCents: number | null;
  readonly lineTotalCents: number | null;
  readonly discountCents: number;
  readonly netTotalCents: number | null;
  readonly discounts: readonly LineDiscountView[];
  readonly taxCategory: TaxCategory | null;
  readonly quantityRules: QuantityRules | null;
  readonly isGift: boolean;
  readonly addedAt: Date;
  readonly issues: readonly LineIssue[];
}

export interface CartView {
  /** null mientras no exista el carrito. */
  readonly id: string | null;
  readonly currency: 'PEN';
  readonly lines: readonly CartLineView[];
  readonly savedForLater: readonly CartLineView[];
  readonly totals: CartTotals;
  /** Qué se aplicó y cuánto (doc 03 §5.4: transparencia). */
  readonly promotions: readonly AppliedPromotionView[];
  /** Códigos ingresados con su estado y, si no aplican, el motivo. */
  readonly coupons: readonly CouponOutcome[];
  /** «Te faltan S/ 23.10 para …». */
  readonly promotionHints: readonly PromotionHintView[];
  readonly igvRateBasisPoints: number;
  readonly checkoutReady: boolean;
}

/** Respuesta de una escritura: `cartToken` solo cuando se creó un carrito de invitado. */
export interface CartMutation {
  readonly cartToken: string | null;
  readonly cart: CartView;
}

/** Encuentra o crea el carrito de quien pide y arma su vista recalculada. */
@Injectable()
export class CartAccess {
  constructor(
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CART_CATALOG) private readonly catalog: CartCatalog,
    @Inject(TAX_RATES) private readonly taxRates: TaxRates,
    @Inject(CART_TOKENS) private readonly tokens: CartTokens,
    @Inject(CART_PROMOTIONS) private readonly promotions: CartPromotions,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  /** Carrito activo; un invitado con token desconocido, fusionado o vencido no tiene. */
  async find(identity: CartIdentity, now: Date): Promise<Cart | null> {
    if (identity.kind === 'customer') return this.carts.findActiveByCustomer(identity.customerId);
    return this.findGuest(identity.token, now);
  }

  async findGuest(token: string | null, now: Date): Promise<Cart | null> {
    if (token === null || token.length === 0) return null;
    const cart = await this.carts.findActiveByTokenHash(this.tokens.hash(token));
    return cart === null || cart.isExpiredAt(now) ? null : cart;
  }

  /**
   * El carrito existente o uno nuevo (aún sin guardar). Un invitado sin carrito válido recibe
   * un token NUEVO: nunca se adopta uno que mande el cliente.
   */
  async findOrCreate(identity: CartIdentity, now: Date): Promise<{ cart: Cart; newToken: string | null }> {
    const existing = await this.find(identity, now);
    if (existing !== null) return { cart: existing, newToken: null };
    if (identity.kind === 'customer') {
      return {
        cart: Cart.createForCustomer({ id: this.ids.next(), customerId: identity.customerId, now }),
        newToken: null,
      };
    }
    const { token, hash } = this.tokens.issue();
    return { cart: Cart.createForGuest({ id: this.ids.next(), tokenHash: hash, now }), newToken: token };
  }

  newLineId(): string {
    return this.ids.next();
  }

  async view(cart: Cart | null, now: Date): Promise<CartView> {
    const lines = cart?.lines ?? [];
    const [offers, rate] = await Promise.all([
      this.catalog.offers([...new Set(lines.map((line) => line.variantId))], now),
      this.taxRates.igvBasisPoints(now),
    ]);
    // Pasos 3–5 del recálculo: promociones sobre las líneas que se pueden comprar (sin regalos).
    const base = priceCart(lines, offers, rate);
    const evaluation = await this.promotions.evaluate({
      lines: base.lines.flatMap((priced) =>
        priced.unitPriceCents === null || priced.offer === null || priced.line.isGift
          ? []
          : [
              {
                lineId: priced.line.id,
                variantId: priced.line.variantId,
                productId: priced.offer.productId,
                unitPriceCents: priced.unitPriceCents,
                quantity: priced.line.quantity,
                compareAtPriceCents: priced.offer.compareAtPriceCents,
              },
            ],
      ),
      couponCodes: cart?.couponCodes ?? [],
      customerId: cart?.customerId ?? null,
      now,
    });
    const { result } = evaluation;
    const discounts = new Map(result.lines.map((line) => [line.lineId, line.discountCents]));
    const priced = priceCart(lines, offers, rate, discounts);
    const names = promotionNames(result);
    return {
      id: cart?.id ?? null,
      currency: 'PEN',
      lines: priced.lines.map((line) => toLineView(line, result, names)),
      savedForLater: priced.savedForLater.map((line) => toLineView(line, result, names)),
      totals: priced.totals,
      promotions: result.applied.map((applied) => ({
        promotionId: applied.promotionId,
        name: applied.publicName,
        couponCode: applied.couponCode,
        discountCents: applied.discountCents,
      })),
      coupons: evaluation.coupons,
      promotionHints: result.hints.map((hint) => ({
        promotionId: hint.promotionId,
        name: hint.publicName,
        missingCents: hint.missingCents,
        message: hint.message,
      })),
      igvRateBasisPoints: priced.igvRateBasisPoints,
      checkoutReady: priced.checkoutReady,
    };
  }
}

function promotionNames(result: EngineResult): Map<string, string> {
  return new Map(result.applied.map((applied) => [applied.promotionId, applied.publicName]));
}

function toLineView(priced: PricedLine, result: EngineResult, names: Map<string, string>): CartLineView {
  const { line, offer } = priced;
  return {
    id: line.id,
    variantId: line.variantId,
    productId: offer?.productId ?? null,
    sku: offer?.sku ?? null,
    title: offer?.productTitle ?? null,
    variantTitle: offer?.variantTitle ?? null,
    slug: offer?.slug ?? null,
    imageUrl: offer?.imageUrl ?? null,
    options: offer?.options ?? [],
    quantity: line.quantity,
    unitPriceCents: priced.unitPriceCents,
    compareAtPriceCents: priced.unitPriceCents === null ? null : (offer?.compareAtPriceCents ?? null),
    lineTotalCents: priced.lineTotalCents,
    discountCents: priced.discountCents,
    netTotalCents: priced.netTotalCents,
    discounts:
      result.lines
        .find((line) => line.lineId === priced.line.id)
        ?.adjustments.map((adjustment) => ({
          promotionId: adjustment.promotionId,
          name: names.get(adjustment.promotionId) ?? '',
          couponCode: adjustment.couponCode,
          amountCents: adjustment.amountCents,
        })) ?? [],
    taxCategory: offer?.taxCategory ?? null,
    quantityRules: offer?.rules ?? null,
    isGift: line.isGift,
    addedAt: line.addedAt,
    issues: priced.issues,
  };
}

import { Inject, Injectable } from '@nestjs/common';
import { type IdGenerator } from '@commerce/kernel';
import {
  UBIGEO_DIRECTORY,
  type UbigeoDirectory,
  type UbigeoPlace,
} from '../../../shared/application/geography';
import { ID_GENERATOR } from '../../../shared/application/tokens';
import { type DeliveryWindow, type ShippingQuote } from '../../shipping/domain/shipping-quote';
import { type ShippingMethodKind } from '../../shipping/domain/shipping-method';
import { Cart, type QuantityRules } from '../domain/cart';
import {
  type CartTotals,
  type LineIssue,
  type PricedLine,
  priceCart,
  type TaxCategory,
} from '../domain/cart-pricing';
import { CART_REPOSITORY, type CartRepository } from '../domain/repositories';
import {
  type CouponOutcome,
  type PromotionEvaluation,
  type ShippingRequest,
} from '../../promotions/application/promotion-evaluator';
import { type EngineResult } from '../../promotions/domain/promotion-engine';
import {
  CART_CATALOG,
  CART_PROMOTIONS,
  CART_SHIPPING,
  CART_TOKENS,
  type CartCatalog,
  type CartPromotions,
  type CartShipping,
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
  readonly promotionClass: 'product' | 'order' | 'shipping';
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

/** Método de envío cotizado para el destino del carrito, con su promoción si la hay. */
export interface ShippingOptionView {
  readonly methodId: string;
  readonly methodCode: string;
  readonly name: string;
  readonly kind: ShippingMethodKind;
  readonly description: string | null;
  /** Con IGV, antes de promociones. */
  readonly priceCents: number;
  readonly discountCents: number;
  readonly finalPriceCents: number;
  /** Entrega estimada en días hábiles (fechas de Lima). */
  readonly delivery: DeliveryWindow;
  readonly promotionId: string | null;
  readonly couponCode: string | null;
}

export interface CartShippingView {
  readonly ubigeo: UbigeoPlace;
  /** Alguna zona activa cubre el distrito. */
  readonly covered: boolean;
  /** Zona que cubre el distrito (el pedido la guarda). */
  readonly zoneCode: string | null;
  readonly options: readonly ShippingOptionView[];
  /** El elegido si sigue disponible; si no, el más barato con su promoción. */
  readonly selectedMethodId: string | null;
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
  /** Destino elegido para cotizar el envío y sus métodos; null si aún no hay. */
  readonly shipping: CartShippingView | null;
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
    @Inject(CART_SHIPPING) private readonly shipping: CartShipping,
    @Inject(UBIGEO_DIRECTORY) private readonly ubigeos: UbigeoDirectory,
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

  /** `email`: el del invitado en el checkout, para revalidar la elegibilidad de las promociones. */
  async view(cart: Cart | null, now: Date, email: string | null = null): Promise<CartView> {
    const lines = cart?.lines ?? [];
    const selection = cart?.shipping ?? null;
    const [offers, rate, place] = await Promise.all([
      this.catalog.offers([...new Set(lines.map((line) => line.variantId))], now),
      this.taxRates.igvBasisPoints(now),
      selection === null ? Promise.resolve(null) : this.ubigeos.find(selection.ubigeoCode),
    ]);
    // Pasos 3–6 del recálculo: promociones sobre las líneas que se pueden comprar (sin regalos)
    // y envío al destino elegido, cotizado con la mercadería ya descontada.
    const base = priceCart(lines, offers, rate);
    const quoted: { value: ShippingQuote | null } = { value: null };
    const shippingRequest: ShippingRequest | null =
      selection === null
        ? null
        : {
            ubigeoCode: selection.ubigeoCode,
            selectedMethodId: selection.methodId,
            quote: async (merchandiseNetCents) => {
              quoted.value = await this.shipping.quote({
                ubigeoCode: selection.ubigeoCode,
                parcel: { weightGrams: parcelWeight(base.lines), merchandiseCents: merchandiseNetCents },
                now,
              });
              return quoted.value.options.map((option) => ({
                methodId: option.methodId,
                methodCode: option.methodCode,
                priceCents: option.priceCents,
              }));
            },
          };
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
      email,
      now,
      shipping: shippingRequest,
    });
    const { result } = evaluation;
    const discounts = new Map(result.lines.map((line) => [line.lineId, line.discountCents]));
    const shippingView =
      selection === null
        ? null
        : toShippingView(selection.ubigeoCode, place, quoted.value, evaluation.shipping);
    const chosen = shippingView?.options.find((option) => option.methodId === shippingView.selectedMethodId);
    const priced = priceCart(lines, offers, rate, discounts, chosen?.finalPriceCents ?? null);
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
        promotionClass: applied.promotionClass,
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
      shipping: shippingView,
      igvRateBasisPoints: priced.igvRateBasisPoints,
      checkoutReady: priced.checkoutReady,
    };
  }
}

/** Peso del paquete: suma de las líneas que se pueden comprar; null si alguna no tiene peso. */
function parcelWeight(lines: readonly PricedLine[]): number | null {
  let total = 0;
  for (const { line, offer, unitPriceCents } of lines) {
    if (offer === null || unitPriceCents === null) continue;
    if (offer.weightGrams === null) return null;
    total += offer.weightGrams * line.quantity;
  }
  return total;
}

function toShippingView(
  ubigeoCode: string,
  place: UbigeoPlace | null,
  quote: ShippingQuote | null,
  promotions: PromotionEvaluation['shipping'],
): CartShippingView {
  const byMethod = new Map(promotions.offers.map((offer) => [offer.methodId, offer]));
  return {
    ubigeo: place ?? { code: ubigeoCode, department: '', province: '', district: '' },
    covered: quote !== null && quote.zone !== null,
    zoneCode: quote?.zone?.code ?? null,
    options: (quote?.options ?? []).map((option) => {
      const discount = byMethod.get(option.methodId);
      const discountCents = discount?.discountCents ?? 0;
      return {
        methodId: option.methodId,
        methodCode: option.methodCode,
        name: option.name,
        kind: option.kind,
        description: option.description,
        priceCents: option.priceCents,
        discountCents,
        finalPriceCents: option.priceCents - discountCents,
        delivery: option.delivery,
        promotionId: discount?.promotionId ?? null,
        couponCode: discount?.couponCode ?? null,
      };
    }),
    selectedMethodId: promotions.selectedMethodId,
  };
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

import {
  type EvaluationInput,
  type PromotionEvaluation,
} from '../../promotions/application/promotion-evaluator';
import { type QuoteRequest } from '../../shipping/application/shipping-quoter';
import { type ShippingQuote } from '../../shipping/domain/shipping-quote';
import { type VariantOffer } from '../domain/cart-pricing';
import { type WishlistProduct } from '../domain/wishlist';

/** Oferta vigente de cada variante (catálogo proyectado + disponibilidad del ERP). */
export interface CartCatalog {
  /** Solo trae las variantes que existen; las demás faltan en el mapa. */
  offers(variantIds: readonly string[], now: Date): Promise<Map<string, VariantOffer>>;
}

/** Tasa del IGV vigente en la fecha de Lima, en puntos básicos (configuración del ERP). */
export interface TaxRates {
  igvBasisPoints(at: Date): Promise<number>;
}

/** Token opaco del carrito de invitado: solo su SHA-256 vive en la BD. */
export interface CartTokens {
  issue(): { readonly token: string; readonly hash: string };
  hash(token: string): string;
}

/** Motor de promociones (módulo `promotions`): descuentos, cupones y avisos del carrito. */
export interface CartPromotions {
  evaluate(input: EvaluationInput): Promise<PromotionEvaluation>;
}

/** Cotizador de envío (módulo `shipping`): zonas, métodos, tarifas y fecha estimada. */
export interface CartShipping {
  quote(request: QuoteRequest): Promise<ShippingQuote>;
}

export const CART_PROMOTIONS = Symbol('CartPromotions');
export const CART_SHIPPING = Symbol('CartShipping');
export const CART_CATALOG = Symbol('CartCatalog');
export const TAX_RATES = Symbol('TaxRates');
export const CART_TOKENS = Symbol('CartTokens');

/** Lo que la tienda muestra hoy de cada variante guardada en una lista de deseos. */
export interface WishlistCatalog {
  /** Solo trae las variantes que existen; las demás faltan en el mapa. */
  describe(variantIds: readonly string[], now: Date): Promise<Map<string, WishlistProduct>>;
}

/** Enlace para compartir una lista: aleatorio, no se deduce del id. */
export interface WishlistShareTokens {
  issue(): string;
}

export const WISHLIST_CATALOG = Symbol('WishlistCatalog');
export const WISHLIST_SHARE_TOKENS = Symbol('WishlistShareTokens');

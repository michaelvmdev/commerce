import { type VariantOffer } from '../domain/cart-pricing';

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

export const CART_CATALOG = Symbol('CartCatalog');
export const TAX_RATES = Symbol('TaxRates');
export const CART_TOKENS = Symbol('CartTokens');

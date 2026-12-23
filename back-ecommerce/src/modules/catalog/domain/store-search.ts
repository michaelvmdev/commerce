import { DomainError, err, ok, type Result } from '@commerce/kernel';

// ─── Búsqueda por texto (doc 01 §7) ──────────────────────────────────────────

/** Como mucho estas palabras de la búsqueda cuentan (el resto se ignora). */
export const MAX_SEARCH_TERMS = 8;
export const MAX_SEARCH_TEXT = 100;
const MAX_TERM_LENGTH = 40;

/**
 * Palabras de la búsqueda sin tildes ni signos, en minúsculas ("Camisetas de algodón" →
 * `camisetas`, `de`, `algodon`). Solo letras y dígitos: así se pueden armar en un `tsquery`
 * sin que el cliente inyecte operadores.
 */
export function searchTerms(text: string): string[] {
  const words = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.slice(0, MAX_TERM_LENGTH));
  return [...new Set(words)].slice(0, MAX_SEARCH_TERMS);
}

/**
 * `tsquery` con todas las palabras como **prefijo** («cami» encuentra «camiseta»): la tienda
 * busca mientras el cliente escribe. Las palabras vacías del español («de», «la») las quita
 * PostgreSQL al aplicar el diccionario.
 */
export function prefixQuery(terms: readonly string[]): string {
  return terms.map((term) => `${term}:*`).join(' & ');
}

// ─── Orden ───────────────────────────────────────────────────────────────────

export const STORE_SORTS = ['relevance', 'newest', 'price_asc', 'price_desc', 'name', 'rating'] as const;
export type StoreSort = (typeof STORE_SORTS)[number];

/** Sin texto no hay relevancia que medir: los más nuevos primero. */
export function effectiveSort(sort: StoreSort | undefined, hasText: boolean): StoreSort {
  if (sort === undefined) return hasText ? 'relevance' : 'newest';
  return sort === 'relevance' && !hasText ? 'newest' : sort;
}

export function validatePriceRange(
  minPriceCents: number | undefined,
  maxPriceCents: number | undefined,
): Result<void, DomainError> {
  if (minPriceCents !== undefined && maxPriceCents !== undefined && minPriceCents > maxPriceCents) {
    return err(
      DomainError.validation('catalog.invalid_price_range', 'El precio mínimo no puede superar al máximo', {
        minPriceCents,
        maxPriceCents,
      }),
    );
  }
  return ok(undefined);
}

// ─── Disponibilidad (doc 01 §6) ──────────────────────────────────────────────

export const AVAILABILITY_STATUSES = [
  'in_stock',
  'low_stock',
  'backorder',
  'preorder',
  'out_of_stock',
] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

/** Proyección de `StockUpdated` de una variante (`variant_availability`). */
export interface StockProjection {
  readonly availableQuantity: number;
  readonly status: AvailabilityStatus;
  readonly allowBackorder: boolean;
}

export interface VariantAvailability {
  readonly status: AvailabilityStatus;
  /** Se puede pedir: hay unidades, se aceptan pedidos sin stock o el stock aún no se proyecta. */
  readonly orderable: boolean;
  /** Unidades que quedan, solo cuando son pocas (`low_stock`): «quedan 3» tiene que ser verdad. */
  readonly remaining: number | null;
}

/**
 * Lo mismo que aplica el carrito (`cart-pricing.ts`): sin proyección no se limita (el ERP aún no
 * informó stock de la variante); con pedidos sin stock permitidos, se puede pedir aunque no haya.
 */
export function variantAvailability(stock: StockProjection | null): VariantAvailability {
  if (stock === null) return { status: 'in_stock', orderable: true, remaining: null };
  const quantity = Math.max(stock.availableQuantity, 0);
  if (quantity === 0) {
    return stock.allowBackorder
      ? { status: stock.status === 'preorder' ? 'preorder' : 'backorder', orderable: true, remaining: null }
      : { status: 'out_of_stock', orderable: false, remaining: null };
  }
  const status = stock.status === 'out_of_stock' ? 'in_stock' : stock.status;
  return { status, orderable: true, remaining: status === 'low_stock' ? quantity : null };
}

/** El mejor estado entre las variantes a la venta (agotado si no hay ninguna). */
export function productAvailability(variants: readonly VariantAvailability[]): AvailabilityStatus {
  let best: AvailabilityStatus = 'out_of_stock';
  for (const variant of variants) {
    if (AVAILABILITY_STATUSES.indexOf(variant.status) < AVAILABILITY_STATUSES.indexOf(best)) {
      best = variant.status;
    }
  }
  return best;
}

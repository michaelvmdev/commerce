import { type SearchParams, oneOf, pageParam, param } from '@/lib/search-params';
import { STORE_SORTS, type StoreSort } from './types';

/** Filtros del listado tal como viven en la URL de la tienda (en español). */
export interface CatalogFilters {
  readonly q: string | undefined;
  readonly brands: readonly string[];
  /** En soles, como los escribe el cliente. */
  readonly min: string | undefined;
  readonly max: string | undefined;
  readonly inStock: boolean;
  readonly onSale: boolean;
  readonly sort: StoreSort | undefined;
  readonly page: number;
}

export const PAGE_SIZE = 24;

export const SORT_LABELS: Readonly<Record<StoreSort, string>> = {
  relevance: 'Más relevantes',
  newest: 'Novedades',
  price_asc: 'Precio: de menor a mayor',
  price_desc: 'Precio: de mayor a menor',
  name: 'Nombre (A–Z)',
  rating: 'Mejor valorados',
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function all(params: SearchParams, name: string): string[] {
  const value = params[name];
  const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return values.flatMap((item) => item.split(',')).map((item) => item.trim());
}

/** Soles con hasta 2 decimales («49.9», «50») → céntimos; lo demás se ignora. */
export function solesToCents(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const normalized = value.replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(normalized)) return undefined;
  return Math.round(Number(normalized) * 100);
}

export function parseCatalogFilters(params: SearchParams): CatalogFilters {
  const q = param(params, 'q');
  return {
    q: q === undefined ? undefined : q.slice(0, 100),
    brands: [...new Set(all(params, 'marca').filter((slug) => SLUG.test(slug)))].slice(0, 20),
    min: solesToCents(param(params, 'min')) === undefined ? undefined : param(params, 'min'),
    max: solesToCents(param(params, 'max')) === undefined ? undefined : param(params, 'max'),
    inStock: param(params, 'stock') === '1',
    onSale: param(params, 'oferta') === '1',
    sort: oneOf(param(params, 'orden'), STORE_SORTS),
    page: Math.min(pageParam(params), 500),
  };
}

/** Parámetros de `GET /store/products`. Un rango invertido se ordena para no dar 422. */
export function searchQuery(filters: CatalogFilters, category?: string) {
  let minPrice = solesToCents(filters.min);
  let maxPrice = solesToCents(filters.max);
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    [minPrice, maxPrice] = [maxPrice, minPrice];
  }
  return {
    page: filters.page,
    pageSize: PAGE_SIZE,
    q: filters.q,
    category,
    brand: filters.brands,
    minPrice,
    maxPrice,
    inStock: filters.inStock ? true : undefined,
    onSale: filters.onSale ? true : undefined,
    sort: filters.sort,
  };
}

/** Querystring de la tienda para los enlaces del listado (página, orden, quitar un filtro). */
export function filtersHref(
  path: string,
  filters: CatalogFilters,
  change: Partial<CatalogFilters> = {},
): string {
  const next = { ...filters, page: 1, ...change };
  const params = new URLSearchParams();
  if (next.q !== undefined) params.set('q', next.q);
  for (const brand of next.brands) params.append('marca', brand);
  if (next.min !== undefined) params.set('min', next.min);
  if (next.max !== undefined) params.set('max', next.max);
  if (next.inStock) params.set('stock', '1');
  if (next.onSale) params.set('oferta', '1');
  if (next.sort !== undefined) params.set('orden', next.sort);
  if (next.page > 1) params.set('pagina', String(next.page));
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
}

/** ¿Hay algún filtro (sin contar texto, orden y página)? */
export function hasFilters(filters: CatalogFilters): boolean {
  return (
    filters.brands.length > 0 ||
    filters.min !== undefined ||
    filters.max !== undefined ||
    filters.inStock ||
    filters.onSale
  );
}

/**
 * Respuestas públicas del catálogo (`/store/products`, `/store/products/:slug`, `/store/categories`).
 * Su Swagger no trae esquema (devuelven las vistas de `catalog/application/queries.ts`), así que se
 * describen aquí. Precios en céntimos **con IGV incluido**.
 */
export const AVAILABILITY_STATUSES = [
  'in_stock',
  'low_stock',
  'backorder',
  'preorder',
  'out_of_stock',
] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

export const STORE_SORTS = ['relevance', 'newest', 'price_asc', 'price_desc', 'name', 'rating'] as const;
export type StoreSort = (typeof STORE_SORTS)[number];

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface PriceView {
  readonly priceCents: number;
  readonly compareAtPriceCents: number | null;
  readonly currency: string;
}

export interface PriceRangeView {
  readonly minCents: number;
  readonly maxCents: number;
  readonly compareAtPriceCents: number | null;
  readonly currency: string;
}

export interface RatingView {
  readonly count: number;
  readonly average: number | null;
}

export interface RatingDetailView extends RatingView {
  readonly histogram: Readonly<Record<'1' | '2' | '3' | '4' | '5', number>>;
  readonly fit: {
    readonly small: number;
    readonly trueToSize: number;
    readonly large: number;
    readonly verdict: 'small' | 'true_to_size' | 'large' | null;
  } | null;
}

export interface ProductSummary {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly subtitle: string | null;
  readonly brand: string | null;
  readonly image: { readonly url: string; readonly altText: string } | null;
  readonly price: PriceRangeView | null;
  readonly availability: AvailabilityStatus;
  readonly rating: RatingView;
}

export interface SearchFacets {
  readonly brands: readonly { readonly slug: string; readonly name: string; readonly count: number }[];
  readonly price: { readonly minCents: number; readonly maxCents: number } | null;
  readonly inStockCount: number;
  readonly onSaleCount: number;
}

export interface SearchResult extends Page<ProductSummary> {
  readonly sort: StoreSort;
  readonly facets: SearchFacets;
}

export interface VariantView {
  readonly id: string;
  readonly sku: string;
  readonly title: string | null;
  readonly optionValues: Readonly<Record<string, string>>;
  readonly price: PriceView | null;
  readonly availability: { readonly status: AvailabilityStatus; readonly remaining: number | null };
  readonly purchasable: boolean;
}

export interface MediaView {
  readonly id: string;
  readonly url: string;
  readonly altText: string;
  readonly variantId: string | null;
  readonly position: number;
}

export interface ProductView {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly subtitle: string | null;
  readonly description: string | null;
  readonly brand: { readonly name: string; readonly slug: string } | null;
  readonly breadcrumb: readonly { readonly name: string; readonly slug: string }[];
  readonly tags: readonly string[];
  readonly seo: { readonly title: string; readonly description: string | null };
  readonly warranty: { readonly months: number; readonly terms: string | null } | null;
  readonly options: readonly { readonly name: string; readonly values: readonly string[] }[];
  readonly variants: readonly VariantView[];
  readonly media: readonly MediaView[];
  readonly price: PriceRangeView | null;
  readonly availability: AvailabilityStatus;
  readonly rating: RatingDetailView;
}

export interface CategoryView {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly slug: string;
  readonly path: string;
  readonly depth: number;
  readonly sortOrder: number;
  readonly description: string | null;
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
}

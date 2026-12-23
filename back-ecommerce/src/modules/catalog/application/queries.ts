import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { CLOCK } from '../../../shared/application/tokens';
import { type ErpItemStatus, type PublicationStatus } from '../domain/erp-catalog-sync';
import { type PublishRequirement } from '../domain/product-listing';
import {
  type AvailabilityStatus,
  effectiveSort,
  prefixQuery,
  searchTerms,
  type StoreSort,
  validatePriceRange,
} from '../domain/store-search';
import {
  PRODUCT_LISTING_REPOSITORY,
  type ProductListingRepository,
  TAXONOMY_REPOSITORY,
  type TaxonomyRepository,
} from '../domain/repositories';
import { type CategoryStatus } from '../domain/taxonomy';

// ─── Vistas ──────────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

/** Precio vigente de la lista por defecto, **con IGV incluido** (proyección del ERP). */
export interface PriceView {
  readonly priceCents: number;
  readonly compareAtPriceCents: number | null;
  readonly currency: string;
}

export interface MediaView {
  readonly id: string;
  readonly url: string;
  readonly altText: string;
  readonly variantId: string | null;
  readonly position: number;
}

export interface CategoryRef {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly path: string;
}

export interface ListingVariantView {
  readonly id: string;
  readonly sku: string;
  readonly title: string | null;
  readonly optionValues: Readonly<Record<string, string>>;
  readonly erpStatus: ErpItemStatus;
  readonly isSellable: boolean;
  readonly price: PriceView | null;
}

/** Ficha completa para el backoffice. */
export interface ListingView {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly subtitle: string | null;
  readonly description: string | null;
  readonly brand: { readonly id: string; readonly name: string } | null;
  readonly primaryCategory: CategoryRef | null;
  readonly secondaryCategories: readonly CategoryRef[];
  readonly tags: readonly string[];
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
  readonly warrantyMonths: number | null;
  readonly warrantyTerms: string | null;
  readonly publicationStatus: PublicationStatus;
  readonly publishedAt: Date | null;
  readonly erpStatus: ErpItemStatus;
  readonly isSellable: boolean;
  readonly variants: readonly ListingVariantView[];
  readonly media: readonly MediaView[];
  readonly updatedAt: Date;
  readonly version: number;
}

export interface ListingSummaryView {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly publicationStatus: PublicationStatus;
  readonly erpStatus: ErpItemStatus;
  readonly mainImageUrl: string | null;
  readonly variantCount: number;
  readonly updatedAt: Date;
  readonly version: number;
}

export interface ListingSearch {
  /** Busca en el título y en los SKU. */
  readonly text?: string;
  readonly publicationStatus?: PublicationStatus;
  readonly categoryId?: string;
  readonly page: number;
  readonly pageSize: number;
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
  readonly status: CategoryStatus;
}

/** Rango de precios de las variantes comprables (con IGV). */
export interface PriceRangeView {
  readonly minCents: number;
  readonly maxCents: number;
  /** Precio "antes" de la variante más barata, si tiene. */
  readonly compareAtPriceCents: number | null;
  readonly currency: string;
}

/** Valoración de las reseñas publicadas (la calcula `reviews`; `average` null sin reseñas). */
export interface StoreRatingView {
  readonly count: number;
  readonly average: number | null;
}

export interface StoreRatingDetailView extends StoreRatingView {
  /** Reseñas por estrellas, de `'1'` a `'5'`. */
  readonly histogram: Readonly<Record<'1' | '2' | '3' | '4' | '5', number>>;
  /** Ajuste de talla que reportan los compradores (solo si alguien lo indicó). */
  readonly fit: {
    readonly small: number;
    readonly trueToSize: number;
    readonly large: number;
    readonly verdict: 'small' | 'true_to_size' | 'large' | null;
  } | null;
}

export interface StoreProductSummary {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly subtitle: string | null;
  readonly brand: string | null;
  readonly image: { readonly url: string; readonly altText: string } | null;
  readonly price: PriceRangeView | null;
  /** El mejor estado entre las variantes a la venta; los agotados van al final de la lista. */
  readonly availability: AvailabilityStatus;
  readonly rating: StoreRatingView;
}

export interface StoreVariantView {
  readonly id: string;
  readonly sku: string;
  readonly title: string | null;
  readonly optionValues: Readonly<Record<string, string>>;
  readonly price: PriceView | null;
  /** `remaining` solo con pocas unidades (`low_stock`). */
  readonly availability: { readonly status: AvailabilityStatus; readonly remaining: number | null };
  /** Vendible en el ERP, activa, con precio vigente y con stock (o pedidos sin stock permitidos). */
  readonly purchasable: boolean;
}

export interface StoreProductView {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly subtitle: string | null;
  readonly description: string | null;
  readonly brand: { readonly name: string; readonly slug: string } | null;
  /** Ruta de la categoría principal, de la raíz a la hoja (migas de pan). */
  readonly breadcrumb: readonly { readonly name: string; readonly slug: string }[];
  readonly tags: readonly string[];
  readonly seo: { readonly title: string; readonly description: string | null };
  readonly warranty: { readonly months: number; readonly terms: string | null } | null;
  readonly options: readonly { readonly name: string; readonly values: readonly string[] }[];
  readonly variants: readonly StoreVariantView[];
  readonly media: readonly MediaView[];
  /** De las variantes a la venta, haya o no stock (un agotado muestra su precio). */
  readonly price: PriceRangeView | null;
  readonly availability: AvailabilityStatus;
  readonly rating: StoreRatingDetailView;
}

export type StoreProductLookup =
  | { readonly kind: 'found'; readonly product: StoreProductView }
  /** El slug cambió: redirección 301 al actual. */
  | { readonly kind: 'moved'; readonly slug: string };

/** Filtros del cliente, tal como llegan. */
export interface StoreSearchRequest {
  readonly text?: string;
  /** Slug de categoría: incluye sus subcategorías y las asignaciones secundarias. */
  readonly categorySlug?: string;
  readonly brandSlugs?: readonly string[];
  /** Sobre el precio más bajo de la ficha, con IGV. */
  readonly minPriceCents?: number;
  readonly maxPriceCents?: number;
  /** Solo lo que se puede pedir hoy. */
  readonly inStock?: boolean;
  /** Solo con precio tachado (rebaja sin condiciones, doc 01 §5.3). */
  readonly onSale?: boolean;
  readonly sort?: StoreSort;
  readonly page: number;
  readonly pageSize: number;
}

/** Lo que consulta el modelo de lectura, ya normalizado. */
export interface StoreSearch {
  readonly text: { readonly raw: string; readonly tsquery: string } | null;
  readonly categorySlug?: string;
  readonly brandSlugs: readonly string[];
  readonly minPriceCents?: number;
  readonly maxPriceCents?: number;
  readonly inStock: boolean;
  readonly onSale: boolean;
  readonly sort: StoreSort;
  readonly page: number;
  readonly pageSize: number;
}

/** Facetas: cada una se cuenta con todos los filtros **menos el suyo**, para poder cambiarlo. */
export interface StoreFacets {
  readonly brands: readonly { readonly slug: string; readonly name: string; readonly count: number }[];
  /** Precio más bajo y más alto de las fichas (con IGV); `null` sin fichas con precio. */
  readonly price: { readonly minCents: number; readonly maxCents: number } | null;
  readonly inStockCount: number;
  readonly onSaleCount: number;
}

export interface StoreSearchResult extends Page<StoreProductSummary> {
  readonly sort: StoreSort;
  readonly facets: StoreFacets;
}

/** Puerto de lectura (CQRS): consultas directas sin reconstruir agregados. */
export interface CatalogReadModel {
  searchListings(criteria: ListingSearch): Promise<Page<ListingSummaryView>>;
  listing(id: string, now: Date): Promise<ListingView | null>;
  categories(onlyPublished: boolean): Promise<CategoryView[]>;
  brands(): Promise<{ id: string; name: string; slug: string }[]>;
  /** Solo productos publicados en categorías publicadas (`null` = la categoría no existe u oculta). */
  storeSearch(criteria: StoreSearch, now: Date): Promise<StoreSearchResult | null>;
  storeProduct(slug: string, now: Date): Promise<StoreProductLookup | null>;
}

export const CATALOG_READ_MODEL = Symbol('CatalogReadModel');

// ─── Backoffice ──────────────────────────────────────────────────────────────

export class SearchListingsQuery {
  constructor(readonly criteria: ListingSearch) {}
}

@QueryHandler(SearchListingsQuery)
export class SearchListingsHandler implements IQueryHandler<SearchListingsQuery, Page<ListingSummaryView>> {
  constructor(@Inject(CATALOG_READ_MODEL) private readonly readModel: CatalogReadModel) {}

  execute({ criteria }: SearchListingsQuery): Promise<Page<ListingSummaryView>> {
    return this.readModel.searchListings(criteria);
  }
}

export interface ListingDetail extends ListingView {
  /** Lo que falta para poder publicar (vacío = se puede publicar). */
  readonly missingRequirements: readonly PublishRequirement[];
}

export class GetListingQuery {
  constructor(readonly productId: string) {}
}

@QueryHandler(GetListingQuery)
export class GetListingHandler implements IQueryHandler<GetListingQuery, Result<ListingDetail, DomainError>> {
  constructor(
    @Inject(CATALOG_READ_MODEL) private readonly readModel: CatalogReadModel,
    @Inject(PRODUCT_LISTING_REPOSITORY) private readonly listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) private readonly taxonomy: TaxonomyRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ productId }: GetListingQuery): Promise<Result<ListingDetail, DomainError>> {
    const [view, listing] = await Promise.all([
      this.readModel.listing(productId, this.clock.now()),
      this.listings.findById(productId),
    ]);
    if (view === null || listing === null) {
      return err(
        DomainError.notFound('catalog.product_not_found', 'El producto no existe en la tienda', {
          productId,
        }),
      );
    }
    const primaryId = listing.primaryCategoryId;
    const primary = primaryId === null ? null : await this.taxonomy.findCategory(primaryId);
    return ok({ ...view, missingRequirements: listing.missingRequirements(primary?.status === 'published') });
  }
}

export class ListCategoriesQuery {
  constructor(readonly onlyPublished: boolean) {}
}

@QueryHandler(ListCategoriesQuery)
export class ListCategoriesHandler implements IQueryHandler<ListCategoriesQuery, CategoryView[]> {
  constructor(@Inject(CATALOG_READ_MODEL) private readonly readModel: CatalogReadModel) {}

  execute({ onlyPublished }: ListCategoriesQuery): Promise<CategoryView[]> {
    return this.readModel.categories(onlyPublished);
  }
}

export class ListBrandsQuery {}

@QueryHandler(ListBrandsQuery)
export class ListBrandsHandler implements IQueryHandler<ListBrandsQuery> {
  constructor(@Inject(CATALOG_READ_MODEL) private readonly readModel: CatalogReadModel) {}

  execute(): Promise<{ id: string; name: string; slug: string }[]> {
    return this.readModel.brands();
  }
}

// ─── Tienda ──────────────────────────────────────────────────────────────────

export class SearchStoreProductsQuery {
  constructor(readonly criteria: StoreSearchRequest) {}
}

@QueryHandler(SearchStoreProductsQuery)
export class SearchStoreProductsHandler implements IQueryHandler<
  SearchStoreProductsQuery,
  Result<StoreSearchResult, DomainError>
> {
  constructor(
    @Inject(CATALOG_READ_MODEL) private readonly readModel: CatalogReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ criteria }: SearchStoreProductsQuery): Promise<Result<StoreSearchResult, DomainError>> {
    const range = validatePriceRange(criteria.minPriceCents, criteria.maxPriceCents);
    if (!range.ok) return range;
    // Una búsqueda sin letras ni dígitos («!!!») no filtra: es como no haber escrito nada.
    const raw = criteria.text?.trim() ?? '';
    const terms = searchTerms(raw);
    const text = terms.length === 0 ? null : { raw, tsquery: prefixQuery(terms) };
    const search: StoreSearch = {
      text,
      ...(criteria.categorySlug === undefined ? {} : { categorySlug: criteria.categorySlug }),
      brandSlugs: [...new Set(criteria.brandSlugs ?? [])],
      ...(criteria.minPriceCents === undefined ? {} : { minPriceCents: criteria.minPriceCents }),
      ...(criteria.maxPriceCents === undefined ? {} : { maxPriceCents: criteria.maxPriceCents }),
      inStock: criteria.inStock === true,
      onSale: criteria.onSale === true,
      sort: effectiveSort(criteria.sort, text !== null),
      page: criteria.page,
      pageSize: criteria.pageSize,
    };
    const page = await this.readModel.storeSearch(search, this.clock.now());
    return page === null
      ? err(
          DomainError.notFound('catalog.category_not_found', 'La categoría no existe', {
            categorySlug: criteria.categorySlug,
          }),
        )
      : ok(page);
  }
}

export class GetStoreProductQuery {
  constructor(readonly slug: string) {}
}

@QueryHandler(GetStoreProductQuery)
export class GetStoreProductHandler implements IQueryHandler<
  GetStoreProductQuery,
  Result<StoreProductLookup, DomainError>
> {
  constructor(
    @Inject(CATALOG_READ_MODEL) private readonly readModel: CatalogReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ slug }: GetStoreProductQuery): Promise<Result<StoreProductLookup, DomainError>> {
    const found = await this.readModel.storeProduct(slug, this.clock.now());
    return found === null
      ? err(DomainError.notFound('catalog.product_not_found', 'El producto no existe', { slug }))
      : ok(found);
  }
}

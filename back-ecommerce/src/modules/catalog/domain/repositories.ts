import { type ProductListing } from './product-listing';
import { type BrandProps, type CategoryProps } from './taxonomy';

/** Ficha comercial (tabla `products` del e-commerce + medios y categorías). */
export interface ProductListingRepository {
  findById(id: string): Promise<ProductListing | null>;
  /** ¿Otro producto ya usa este slug? */
  slugTaken(slug: string, exceptProductId: string): Promise<boolean>;
  /**
   * Guarda con concurrencia optimista (`products.version`): si otro cambió la ficha, lanza
   * `ConcurrencyConflictError`. Registra `listing.slugRedirects` en `slug_redirects`.
   */
  save(listing: ProductListing): Promise<void>;
}

export interface TaxonomyRepository {
  findCategory(id: string): Promise<CategoryProps | null>;
  /** Ids que no existen (para validar una lista). */
  missingCategories(ids: readonly string[]): Promise<string[]>;
  categorySlugTaken(slug: string): Promise<boolean>;
  createCategory(category: CategoryProps): Promise<void>;
  updateCategory(category: CategoryProps): Promise<void>;
  brandExists(id: string): Promise<boolean>;
  brandSlugTaken(slug: string): Promise<boolean>;
  createBrand(brand: BrandProps): Promise<void>;
}

export const PRODUCT_LISTING_REPOSITORY = Symbol('ProductListingRepository');
export const TAXONOMY_REPOSITORY = Symbol('TaxonomyRepository');

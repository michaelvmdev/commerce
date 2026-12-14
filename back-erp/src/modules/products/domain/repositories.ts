import { type Brand, type ProductCategory } from './catalog-references';
import { type Product } from './product';
import { type VariantPrice } from './variant-price';

/** Mensaje para el outbox (evento de integración ya validado contra su contrato). */
export interface OutboxMessage {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly occurredAt: Date;
  readonly correlationId?: string;
}

export interface ProductRepository {
  findById(id: string): Promise<Product | null>;
  /** SKUs (normalizados) que ya existen en cualquier producto. */
  findExistingSkus(skus: readonly string[]): Promise<string[]>;
  /**
   * Inserta o actualiza con concurrencia optimista (`ConcurrencyConflictError` del kernel) y
   * escribe los eventos de integración en el outbox **en la misma transacción**.
   */
  save(product: Product, outbox: readonly OutboxMessage[]): Promise<void>;
}

export interface VariantPriceRepository {
  /** Precio de la variante en la lista por defecto, con el historial reciente. */
  findForVariant(variantId: string, historySince: Date): Promise<VariantPrice | null>;
  save(price: VariantPrice, outbox: readonly OutboxMessage[]): Promise<void>;
}

export interface CatalogReferenceRepository {
  categoryExists(id: string): Promise<boolean>;
  categoryCodeTaken(code: string): Promise<boolean>;
  createCategory(category: ProductCategory): Promise<void>;
  brandExists(id: string): Promise<boolean>;
  /** Comparación sin distinguir mayúsculas. */
  brandNameTaken(name: string): Promise<boolean>;
  createBrand(brand: Brand): Promise<void>;
}

export const PRODUCT_REPOSITORY = Symbol('ProductRepository');
export const VARIANT_PRICE_REPOSITORY = Symbol('VariantPriceRepository');
export const CATALOG_REFERENCE_REPOSITORY = Symbol('CatalogReferenceRepository');

import { ConcurrencyConflictError, FixedClock, UuidV7Generator } from '@commerce/kernel';
import {
  AddVariantHandler,
  ChangeStatusHandler,
  CreateBrandHandler,
  CreateCategoryHandler,
  CreateProductHandler,
  SetVariantPriceHandler,
  UpdateProductHandler,
  UpdateVariantHandler,
} from '../../src/modules/products/application/product-commands';
import { type Brand, type ProductCategory } from '../../src/modules/products/domain/catalog-references';
import { Product, type ProductProps } from '../../src/modules/products/domain/product';
import {
  type CatalogReferenceRepository,
  type OutboxMessage,
  type ProductRepository,
  type VariantPriceRepository,
} from '../../src/modules/products/domain/repositories';
import { type PricePeriod, VariantPrice } from '../../src/modules/products/domain/variant-price';

/** Dobles en memoria de los puertos de `products` (misma semántica que los repositorios Prisma). */

export class InMemoryOutbox {
  readonly messages: OutboxMessage[] = [];

  ofType(eventType: string): OutboxMessage[] {
    return this.messages.filter((message) => message.eventType === eventType);
  }
}

export class InMemoryProducts implements ProductRepository {
  readonly rows = new Map<string, ProductProps>();
  /** Versión de cada variante (la incrementan los cambios de precio). */
  readonly variantVersions = new Map<string, number>();

  constructor(private readonly outbox: InMemoryOutbox) {}

  async findById(id: string): Promise<Product | null> {
    const row = this.rows.get(id);
    return row ? Product.restore(id, structuredClone(row)) : null;
  }

  async findExistingSkus(skus: readonly string[]): Promise<string[]> {
    const existing = new Set(
      [...this.rows.values()].flatMap((row) => row.variants.map((variant) => variant.sku)),
    );
    return skus.filter((sku) => existing.has(sku));
  }

  async save(product: Product, outbox: readonly OutboxMessage[]): Promise<void> {
    const snapshot = structuredClone(product.snapshot()) as ProductProps;
    const stored = this.rows.get(product.id);
    if (stored && stored.version !== snapshot.version)
      throw new ConcurrencyConflictError('Product', product.id);
    if (!stored && !product.isNew) throw new ConcurrencyConflictError('Product', product.id);
    this.rows.set(product.id, { ...snapshot, version: product.nextVersion });
    for (const variant of snapshot.variants) {
      if (!this.variantVersions.has(variant.id)) this.variantVersions.set(variant.id, 0);
    }
    this.outbox.messages.push(...outbox);
  }
}

interface StoredPrice {
  priceCents: number;
  compareAtPriceCents: number | null;
  minimumPriceCents: number | null;
}

export class InMemoryVariantPrices implements VariantPriceRepository {
  readonly current = new Map<string, StoredPrice>();
  readonly history: (PricePeriod & { variantId: string; reason: string | null; changedByUserId: string })[] =
    [];

  constructor(
    private readonly products: InMemoryProducts,
    private readonly outbox: InMemoryOutbox,
  ) {}

  async findForVariant(variantId: string, historySince: Date): Promise<VariantPrice | null> {
    const variant = [...this.products.rows.values()]
      .flatMap((row) => row.variants)
      .find((candidate) => candidate.id === variantId);
    if (!variant) return null;
    const price = this.current.get(variantId);
    return VariantPrice.restore({
      variantId,
      variantStatus: variant.status,
      taxCategory: variant.taxCategory,
      priceListId: 'price-list-default',
      priceListCode: 'DEFAULT',
      currency: 'PEN',
      priceCents: price?.priceCents ?? null,
      compareAtPriceCents: price?.compareAtPriceCents ?? null,
      minimumPriceCents: price?.minimumPriceCents ?? null,
      recentHistory: this.history.filter(
        (period) =>
          period.variantId === variantId && (period.validTo === null || period.validTo >= historySince),
      ),
      variantVersion: this.products.variantVersions.get(variantId) ?? 0,
    });
  }

  async save(price: VariantPrice, outbox: readonly OutboxMessage[]): Promise<void> {
    const change = price.pendingChange;
    if (!change) return;
    const version = this.products.variantVersions.get(price.variantId) ?? 0;
    if (version + 1 !== price.nextVersion)
      throw new ConcurrencyConflictError('VariantPrice', price.variantId);
    this.products.variantVersions.set(price.variantId, version + 1);
    for (const period of this.history) {
      if (period.variantId === price.variantId && period.validTo === null) {
        Object.assign(period, { validTo: change.at });
      }
    }
    this.history.push({
      variantId: price.variantId,
      priceCents: change.priceCents,
      compareAtPriceCents: change.compareAtPriceCents,
      validFrom: change.at,
      validTo: null,
      reason: change.reason,
      changedByUserId: change.changedBy,
    });
    this.current.set(price.variantId, {
      priceCents: change.priceCents,
      compareAtPriceCents: change.compareAtPriceCents,
      minimumPriceCents: change.minimumPriceCents,
    });
    this.outbox.messages.push(...outbox);
  }
}

export class InMemoryCatalogReferences implements CatalogReferenceRepository {
  readonly categories = new Map<string, ProductCategory>();
  readonly brands = new Map<string, Brand>();

  async categoryExists(id: string): Promise<boolean> {
    return this.categories.has(id);
  }

  async categoryCodeTaken(code: string): Promise<boolean> {
    return [...this.categories.values()].some((category) => category.code === code);
  }

  async createCategory(category: ProductCategory): Promise<void> {
    this.categories.set(category.id, category);
  }

  async brandExists(id: string): Promise<boolean> {
    return this.brands.has(id);
  }

  async brandNameTaken(name: string): Promise<boolean> {
    return [...this.brands.values()].some((brand) => brand.name.toLowerCase() === name.toLowerCase());
  }

  async createBrand(brand: Brand): Promise<void> {
    this.brands.set(brand.id, brand);
  }
}

export function createProductsTestbed(now = new Date('2026-12-13T15:00:00.000Z')) {
  const clock = new FixedClock(now);
  const ids = new UuidV7Generator(clock);
  const outbox = new InMemoryOutbox();
  const products = new InMemoryProducts(outbox);
  const prices = new InMemoryVariantPrices(products, outbox);
  const references = new InMemoryCatalogReferences();
  return {
    clock,
    ids,
    outbox,
    products,
    prices,
    references,
    createProduct: new CreateProductHandler(products, references, clock, ids),
    updateProduct: new UpdateProductHandler(products, references, clock, ids),
    addVariant: new AddVariantHandler(products, references, clock, ids),
    updateVariant: new UpdateVariantHandler(products, references, clock, ids),
    changeStatus: new ChangeStatusHandler(products, references, clock, ids),
    setPrice: new SetVariantPriceHandler(prices, clock, ids),
    createCategory: new CreateCategoryHandler(references, ids),
    createBrand: new CreateBrandHandler(references, ids),
  };
}

import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { newBrand, newCategory } from '../domain/catalog-references';
import { Sku } from '../domain/identifiers';
import {
  type ItemStatus,
  Product,
  type ProductDetailsPatch,
  type TaxCategory,
  type VariantPatch,
} from '../domain/product';
import {
  CATALOG_REFERENCE_REPOSITORY,
  type CatalogReferenceRepository,
  PRODUCT_REPOSITORY,
  type ProductRepository,
  VARIANT_PRICE_REPOSITORY,
  type VariantPriceRepository,
} from '../domain/repositories';
import { COMPARE_AT_LOOKBACK_DAYS } from '../domain/variant-price';
import { priceOutbox, productOutbox } from './integration-events';

export interface VariantInput {
  readonly sku: string;
  readonly name?: string | null;
  readonly optionValues?: Record<string, string>;
  readonly barcode?: string | null;
  readonly taxCategory?: TaxCategory;
  readonly isSellable?: boolean;
  readonly weightGrams?: number | null;
}

/** Identificadores devueltos tras crear o agregar (para el `Location` y el front). */
export interface ProductRef {
  readonly id: string;
  readonly version: number;
  readonly variantIds: readonly string[];
}

/** Lógica común: cargar, validar la versión esperada, comprobar referencias y guardar con outbox. */
abstract class ProductCommandSupport {
  constructor(
    protected readonly products: ProductRepository,
    protected readonly references: CatalogReferenceRepository,
    protected readonly clock: Clock,
    protected readonly ids: IdGenerator,
  ) {}

  protected async load(productId: string, expectedVersion?: number): Promise<Result<Product, DomainError>> {
    const product = await this.products.findById(productId);
    if (!product) {
      return err(DomainError.notFound('products.not_found', 'El producto no existe', { productId }));
    }
    if (expectedVersion !== undefined && expectedVersion !== product.version) {
      return err(
        DomainError.conflict(
          'products.version_mismatch',
          'El producto cambió desde que lo abriste; recárgalo',
          {
            expectedVersion,
            currentVersion: product.version,
          },
        ),
      );
    }
    return ok(product);
  }

  protected async ensureReferences(refs: {
    categoryId?: string | null;
    brandId?: string | null;
  }): Promise<Result<void, DomainError>> {
    if (refs.categoryId && !(await this.references.categoryExists(refs.categoryId))) {
      return err(
        DomainError.validation('products.unknown_category', 'La categoría no existe', {
          categoryId: refs.categoryId,
        }),
      );
    }
    if (refs.brandId && !(await this.references.brandExists(refs.brandId))) {
      return err(
        DomainError.validation('products.unknown_brand', 'La marca no existe', { brandId: refs.brandId }),
      );
    }
    return ok(undefined);
  }

  /** El SKU es único en toda la empresa (la BD también lo garantiza con un índice único). */
  protected async ensureSkusAvailable(skus: readonly string[]): Promise<Result<void, DomainError>> {
    const normalized = skus
      .map((sku) => Sku.of(sku))
      .flatMap((result) => (result.ok ? [result.value.value] : []));
    const taken = await this.products.findExistingSkus(normalized);
    return taken.length === 0
      ? ok(undefined)
      : err(DomainError.conflict('products.sku_taken', 'Hay SKUs que ya existen', { skus: taken }));
  }

  /** Guarda solo si hubo cambios; devuelve la versión resultante. */
  protected async persist(product: Product, now: Date): Promise<ProductRef> {
    const changed = product.pullDomainEvents().length > 0;
    const version = changed ? product.nextVersion : product.version;
    if (changed) await this.products.save(product, productOutbox(product, this.ids, now));
    return { id: product.id, version, variantIds: product.variants.map((variant) => variant.id) };
  }
}

// ─── Alta ────────────────────────────────────────────────────────────────────

export class CreateProductCommand {
  constructor(
    readonly input: {
      readonly name: string;
      readonly kind: string;
      readonly description?: string | null;
      readonly categoryId?: string | null;
      readonly brandId?: string | null;
      readonly variants: readonly VariantInput[];
    },
  ) {}
}

@CommandHandler(CreateProductCommand)
export class CreateProductHandler
  extends ProductCommandSupport
  implements ICommandHandler<CreateProductCommand, Result<ProductRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_REPOSITORY) products: ProductRepository,
    @Inject(CATALOG_REFERENCE_REPOSITORY) references: CatalogReferenceRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(products, references, clock, ids);
  }

  async execute({ input }: CreateProductCommand): Promise<Result<ProductRef, DomainError>> {
    const now = this.clock.now();
    const created = Product.create({
      ...input,
      id: this.ids.next(),
      variants: input.variants.map((variant) => ({ ...variant, id: this.ids.next() })),
      now,
    });
    if (!created.ok) return created;
    const references = await this.ensureReferences(input);
    if (!references.ok) return references;
    const skus = await this.ensureSkusAvailable(created.value.variants.map((variant) => variant.sku));
    if (!skus.ok) return skus;
    return ok(await this.persist(created.value, now));
  }
}

// ─── Edición ─────────────────────────────────────────────────────────────────

export class UpdateProductCommand {
  constructor(
    readonly productId: string,
    readonly patch: ProductDetailsPatch,
    readonly expectedVersion?: number,
  ) {}
}

@CommandHandler(UpdateProductCommand)
export class UpdateProductHandler
  extends ProductCommandSupport
  implements ICommandHandler<UpdateProductCommand, Result<ProductRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_REPOSITORY) products: ProductRepository,
    @Inject(CATALOG_REFERENCE_REPOSITORY) references: CatalogReferenceRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(products, references, clock, ids);
  }

  async execute(cmd: UpdateProductCommand): Promise<Result<ProductRef, DomainError>> {
    const product = await this.load(cmd.productId, cmd.expectedVersion);
    if (!product.ok) return product;
    const references = await this.ensureReferences(cmd.patch);
    if (!references.ok) return references;
    const now = this.clock.now();
    const updated = product.value.updateDetails(cmd.patch, now);
    if (!updated.ok) return updated;
    return ok(await this.persist(product.value, now));
  }
}

export class AddVariantCommand {
  constructor(
    readonly productId: string,
    readonly variant: VariantInput,
    readonly expectedVersion?: number,
  ) {}
}

@CommandHandler(AddVariantCommand)
export class AddVariantHandler
  extends ProductCommandSupport
  implements ICommandHandler<AddVariantCommand, Result<ProductRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_REPOSITORY) products: ProductRepository,
    @Inject(CATALOG_REFERENCE_REPOSITORY) references: CatalogReferenceRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(products, references, clock, ids);
  }

  async execute(cmd: AddVariantCommand): Promise<Result<ProductRef, DomainError>> {
    const product = await this.load(cmd.productId, cmd.expectedVersion);
    if (!product.ok) return product;
    const now = this.clock.now();
    const added = product.value.addVariant({ ...cmd.variant, id: this.ids.next() }, now);
    if (!added.ok) return added;
    const skus = await this.ensureSkusAvailable([added.value.sku]);
    if (!skus.ok) return skus;
    return ok(await this.persist(product.value, now));
  }
}

export class UpdateVariantCommand {
  constructor(
    readonly productId: string,
    readonly variantId: string,
    readonly patch: VariantPatch,
    readonly expectedVersion?: number,
  ) {}
}

@CommandHandler(UpdateVariantCommand)
export class UpdateVariantHandler
  extends ProductCommandSupport
  implements ICommandHandler<UpdateVariantCommand, Result<ProductRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_REPOSITORY) products: ProductRepository,
    @Inject(CATALOG_REFERENCE_REPOSITORY) references: CatalogReferenceRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(products, references, clock, ids);
  }

  async execute(cmd: UpdateVariantCommand): Promise<Result<ProductRef, DomainError>> {
    const product = await this.load(cmd.productId, cmd.expectedVersion);
    if (!product.ok) return product;
    const now = this.clock.now();
    const updated = product.value.updateVariant(cmd.variantId, cmd.patch, now);
    if (!updated.ok) return updated;
    return ok(await this.persist(product.value, now));
  }
}

/** Cambia el estado del producto (`variantId` nulo) o de una variante. */
export class ChangeStatusCommand {
  constructor(
    readonly productId: string,
    readonly variantId: string | null,
    readonly status: ItemStatus,
    readonly expectedVersion?: number,
  ) {}
}

@CommandHandler(ChangeStatusCommand)
export class ChangeStatusHandler
  extends ProductCommandSupport
  implements ICommandHandler<ChangeStatusCommand, Result<ProductRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_REPOSITORY) products: ProductRepository,
    @Inject(CATALOG_REFERENCE_REPOSITORY) references: CatalogReferenceRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(products, references, clock, ids);
  }

  async execute(cmd: ChangeStatusCommand): Promise<Result<ProductRef, DomainError>> {
    const product = await this.load(cmd.productId, cmd.expectedVersion);
    if (!product.ok) return product;
    const now = this.clock.now();
    const changed =
      cmd.variantId === null
        ? product.value.changeStatus(cmd.status, now)
        : product.value.changeVariantStatus(cmd.variantId, cmd.status, now);
    if (!changed.ok) return changed;
    return ok(await this.persist(product.value, now));
  }
}

// ─── Precios ─────────────────────────────────────────────────────────────────

export class SetVariantPriceCommand {
  constructor(
    readonly actorId: string,
    readonly variantId: string,
    readonly price: {
      readonly priceCents: number;
      readonly compareAtPriceCents: number | null;
      readonly minimumPriceCents: number | null;
      readonly reason?: string | null;
    },
  ) {}
}

export interface PriceRef {
  readonly variantId: string;
  readonly changed: boolean;
}

@CommandHandler(SetVariantPriceCommand)
export class SetVariantPriceHandler implements ICommandHandler<
  SetVariantPriceCommand,
  Result<PriceRef, DomainError>
> {
  constructor(
    @Inject(VARIANT_PRICE_REPOSITORY) private readonly prices: VariantPriceRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: SetVariantPriceCommand): Promise<Result<PriceRef, DomainError>> {
    const now = this.clock.now();
    const historySince = new Date(now.getTime() - COMPARE_AT_LOOKBACK_DAYS * 86_400_000);
    const price = await this.prices.findForVariant(cmd.variantId, historySince);
    if (!price) {
      return err(
        DomainError.notFound('products.variant_not_found', 'La variante no existe', {
          variantId: cmd.variantId,
        }),
      );
    }
    const changed = price.change({ ...cmd.price, changedBy: cmd.actorId, at: now });
    if (!changed.ok) return changed;
    if (changed.value) await this.prices.save(price, priceOutbox(price, this.ids));
    price.pullDomainEvents();
    return ok({ variantId: cmd.variantId, changed: changed.value });
  }
}

// ─── Categorías y marcas ─────────────────────────────────────────────────────

export class CreateCategoryCommand {
  constructor(
    readonly input: { readonly code: string; readonly name: string; readonly parentId?: string | null },
  ) {}
}

@CommandHandler(CreateCategoryCommand)
export class CreateCategoryHandler implements ICommandHandler<
  CreateCategoryCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(CATALOG_REFERENCE_REPOSITORY) private readonly references: CatalogReferenceRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input }: CreateCategoryCommand): Promise<Result<{ id: string }, DomainError>> {
    const category = newCategory({ ...input, id: this.ids.next() });
    if (!category.ok) return category;
    if (category.value.parentId && !(await this.references.categoryExists(category.value.parentId))) {
      return err(
        DomainError.validation('products.unknown_category', 'La categoría padre no existe', {
          categoryId: category.value.parentId,
        }),
      );
    }
    if (await this.references.categoryCodeTaken(category.value.code)) {
      return err(
        DomainError.conflict('products.category_code_taken', 'Ya existe una categoría con ese código', {
          code: category.value.code,
        }),
      );
    }
    await this.references.createCategory(category.value);
    return ok({ id: category.value.id });
  }
}

export class CreateBrandCommand {
  constructor(readonly name: string) {}
}

@CommandHandler(CreateBrandCommand)
export class CreateBrandHandler implements ICommandHandler<
  CreateBrandCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(CATALOG_REFERENCE_REPOSITORY) private readonly references: CatalogReferenceRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ name }: CreateBrandCommand): Promise<Result<{ id: string }, DomainError>> {
    const brand = newBrand({ id: this.ids.next(), name });
    if (!brand.ok) return brand;
    if (await this.references.brandNameTaken(brand.value.name)) {
      return err(
        DomainError.conflict('products.brand_name_taken', 'Ya existe una marca con ese nombre', {
          name: brand.value.name,
        }),
      );
    }
    await this.references.createBrand(brand.value);
    return ok({ id: brand.value.id });
  }
}

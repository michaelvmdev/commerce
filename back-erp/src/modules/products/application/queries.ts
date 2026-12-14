import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ItemStatus, type ProductKind, type TaxCategory } from '../domain/product';

export interface VariantView {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly optionValues: Readonly<Record<string, string>>;
  readonly barcode: string | null;
  readonly baseUomCode: string;
  readonly taxCategory: TaxCategory;
  readonly isSellable: boolean;
  readonly weightGrams: number | null;
  readonly status: ItemStatus;
  /** Precio de la lista por defecto, con IGV. `null` = todavía sin precio. */
  readonly price: {
    readonly priceCents: number;
    readonly compareAtPriceCents: number | null;
    readonly minimumPriceCents: number | null;
    readonly currency: string;
  } | null;
}

export interface ProductView {
  readonly id: string;
  readonly name: string;
  readonly kind: ProductKind;
  readonly description: string | null;
  readonly category: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly brand: { readonly id: string; readonly name: string } | null;
  readonly status: ItemStatus;
  readonly variants: readonly VariantView[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

export interface PriceHistoryView {
  readonly priceCents: number;
  readonly compareAtPriceCents: number | null;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly reason: string | null;
  readonly changedByUserId: string | null;
}

export interface ProductSearch {
  /** Busca en el nombre del producto y en SKU / código de barras de sus variantes. */
  readonly text?: string;
  readonly status?: ItemStatus;
  readonly categoryId?: string;
  readonly brandId?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

/** Puerto de lectura (CQRS): consultas directas sin reconstruir agregados. */
export interface ProductReadModel {
  search(criteria: ProductSearch): Promise<Page<ProductView>>;
  findById(id: string): Promise<ProductView | null>;
  /** `null` si la variante no existe. */
  priceHistory(variantId: string): Promise<PriceHistoryView[] | null>;
  categories(): Promise<
    { id: string; code: string; name: string; parentId: string | null; isActive: boolean }[]
  >;
  brands(): Promise<{ id: string; name: string; isActive: boolean }[]>;
}

export const PRODUCT_READ_MODEL = Symbol('ProductReadModel');

export class SearchProductsQuery {
  constructor(readonly criteria: ProductSearch) {}
}

@QueryHandler(SearchProductsQuery)
export class SearchProductsHandler implements IQueryHandler<SearchProductsQuery, Page<ProductView>> {
  constructor(@Inject(PRODUCT_READ_MODEL) private readonly readModel: ProductReadModel) {}

  execute({ criteria }: SearchProductsQuery): Promise<Page<ProductView>> {
    const text = criteria.text?.trim();
    return this.readModel.search({ ...criteria, text: text === '' ? undefined : text });
  }
}

export class GetProductQuery {
  constructor(readonly productId: string) {}
}

@QueryHandler(GetProductQuery)
export class GetProductHandler implements IQueryHandler<GetProductQuery, Result<ProductView, DomainError>> {
  constructor(@Inject(PRODUCT_READ_MODEL) private readonly readModel: ProductReadModel) {}

  async execute({ productId }: GetProductQuery): Promise<Result<ProductView, DomainError>> {
    const product = await this.readModel.findById(productId);
    return product
      ? ok(product)
      : err(DomainError.notFound('products.not_found', 'El producto no existe', { productId }));
  }
}

export class GetPriceHistoryQuery {
  constructor(readonly variantId: string) {}
}

@QueryHandler(GetPriceHistoryQuery)
export class GetPriceHistoryHandler implements IQueryHandler<
  GetPriceHistoryQuery,
  Result<PriceHistoryView[], DomainError>
> {
  constructor(@Inject(PRODUCT_READ_MODEL) private readonly readModel: ProductReadModel) {}

  async execute({ variantId }: GetPriceHistoryQuery): Promise<Result<PriceHistoryView[], DomainError>> {
    const history = await this.readModel.priceHistory(variantId);
    return history
      ? ok(history)
      : err(DomainError.notFound('products.variant_not_found', 'La variante no existe', { variantId }));
  }
}

export class ListCategoriesQuery {}

@QueryHandler(ListCategoriesQuery)
export class ListCategoriesHandler implements IQueryHandler<ListCategoriesQuery> {
  constructor(@Inject(PRODUCT_READ_MODEL) private readonly readModel: ProductReadModel) {}

  execute(): ReturnType<ProductReadModel['categories']> {
    return this.readModel.categories();
  }
}

export class ListBrandsQuery {}

@QueryHandler(ListBrandsQuery)
export class ListBrandsHandler implements IQueryHandler<ListBrandsQuery> {
  constructor(@Inject(PRODUCT_READ_MODEL) private readonly readModel: ProductReadModel) {}

  execute(): ReturnType<ProductReadModel['brands']> {
    return this.readModel.brands();
  }
}

import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import {
  AddVariantHandler,
  ChangeStatusHandler,
  CreateBrandHandler,
  CreateCategoryHandler,
  CreateProductHandler,
  SetVariantPriceHandler,
  UpdateProductHandler,
  UpdateVariantHandler,
} from './application/product-commands';
import {
  GetPriceHistoryHandler,
  GetProductHandler,
  ListBrandsHandler,
  ListCategoriesHandler,
  PRODUCT_READ_MODEL,
  SearchProductsHandler,
} from './application/queries';
import {
  CATALOG_REFERENCE_REPOSITORY,
  PRODUCT_REPOSITORY,
  VARIANT_PRICE_REPOSITORY,
} from './domain/repositories';
import {
  CatalogReferencesController,
  ProductsController,
  VariantPricesController,
} from './infrastructure/http/products.controller';
import {
  PrismaCatalogReferenceRepository,
  PrismaProductRepository,
  PrismaVariantPriceRepository,
} from './infrastructure/persistence/prisma-products.repositories';
import { PrismaProductReadModel } from './infrastructure/persistence/prisma-product.read-model';

/** Maestro de productos del ERP: SKU, variantes, precio con IGV e historial (docs 01 y 13). */
@Module({
  imports: [CqrsModule],
  controllers: [ProductsController, VariantPricesController, CatalogReferencesController],
  providers: [
    CreateProductHandler,
    UpdateProductHandler,
    AddVariantHandler,
    UpdateVariantHandler,
    ChangeStatusHandler,
    SetVariantPriceHandler,
    CreateCategoryHandler,
    CreateBrandHandler,
    SearchProductsHandler,
    GetProductHandler,
    GetPriceHistoryHandler,
    ListCategoriesHandler,
    ListBrandsHandler,
    { provide: PRODUCT_REPOSITORY, useClass: PrismaProductRepository },
    { provide: VARIANT_PRICE_REPOSITORY, useClass: PrismaVariantPriceRepository },
    { provide: CATALOG_REFERENCE_REPOSITORY, useClass: PrismaCatalogReferenceRepository },
    { provide: PRODUCT_READ_MODEL, useClass: PrismaProductReadModel },
  ],
})
export class ProductsModule {}

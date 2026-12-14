import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { FilesModule } from '../files/files.module';
import {
  AddListingMediaHandler,
  HideListingHandler,
  PublishListingHandler,
  RemoveListingMediaHandler,
  ReorderListingMediaHandler,
  SetListingCategoriesHandler,
  UpdateListingHandler,
  UpdateListingMediaHandler,
} from './application/listing-commands';
import {
  CATALOG_READ_MODEL,
  GetListingHandler,
  GetStoreProductHandler,
  ListBrandsHandler,
  ListCategoriesHandler,
  SearchListingsHandler,
  SearchStoreProductsHandler,
} from './application/queries';
import {
  CATALOG_PROJECTION,
  type CatalogProjection,
  SyncCatalogFromErp,
} from './application/sync-catalog-from-erp';
import {
  CreateBrandHandler,
  CreateCategoryHandler,
  UpdateCategoryHandler,
} from './application/taxonomy-commands';
import { PRODUCT_LISTING_REPOSITORY, TAXONOMY_REPOSITORY } from './domain/repositories';
import { CatalogBackofficeController } from './infrastructure/http/catalog-backoffice.controller';
import { StoreCatalogController } from './infrastructure/http/store-catalog.controller';
import { PrismaCatalogProjection } from './infrastructure/persistence/prisma-catalog.projection';
import { PrismaCatalogReadModel } from './infrastructure/persistence/prisma-catalog.read-model';
import {
  PrismaProductListingRepository,
  PrismaTaxonomyRepository,
} from './infrastructure/persistence/prisma-listing.repositories';

/**
 * Catálogo de la tienda (doc 01, doc 17 §3.5): proyección del maestro del ERP, ficha editable
 * (textos, SEO, garantía, categorías, imágenes), publicación con condiciones mínimas y el
 * catálogo público de la tienda.
 */
@Module({
  imports: [CqrsModule, FilesModule],
  controllers: [CatalogBackofficeController, StoreCatalogController],
  providers: [
    { provide: CATALOG_PROJECTION, useClass: PrismaCatalogProjection },
    {
      provide: SyncCatalogFromErp,
      inject: [CATALOG_PROJECTION],
      useFactory: (projection: CatalogProjection) => new SyncCatalogFromErp(projection),
    },
    { provide: PRODUCT_LISTING_REPOSITORY, useClass: PrismaProductListingRepository },
    { provide: TAXONOMY_REPOSITORY, useClass: PrismaTaxonomyRepository },
    { provide: CATALOG_READ_MODEL, useClass: PrismaCatalogReadModel },
    UpdateListingHandler,
    SetListingCategoriesHandler,
    PublishListingHandler,
    HideListingHandler,
    AddListingMediaHandler,
    UpdateListingMediaHandler,
    ReorderListingMediaHandler,
    RemoveListingMediaHandler,
    CreateCategoryHandler,
    UpdateCategoryHandler,
    CreateBrandHandler,
    SearchListingsHandler,
    GetListingHandler,
    ListCategoriesHandler,
    ListBrandsHandler,
    SearchStoreProductsHandler,
    GetStoreProductHandler,
  ],
  exports: [SyncCatalogFromErp],
})
export class CatalogModule {}

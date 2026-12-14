import { Module } from '@nestjs/common';
import {
  CATALOG_PROJECTION,
  type CatalogProjection,
  SyncCatalogFromErp,
} from './application/sync-catalog-from-erp';
import { PrismaCatalogProjection } from './infrastructure/persistence/prisma-catalog.projection';

/**
 * Catálogo de la tienda (doc 01). Por ahora: proyección del maestro del ERP (productos,
 * variantes, opciones y precio) con la ficha en borrador (doc 17 §3.5).
 */
@Module({
  providers: [
    { provide: CATALOG_PROJECTION, useClass: PrismaCatalogProjection },
    {
      provide: SyncCatalogFromErp,
      inject: [CATALOG_PROJECTION],
      useFactory: (projection: CatalogProjection) => new SyncCatalogFromErp(projection),
    },
  ],
  exports: [SyncCatalogFromErp],
})
export class CatalogModule {}

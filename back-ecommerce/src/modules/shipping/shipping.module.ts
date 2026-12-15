import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  GetShippingZoneHandler,
  ListShippingMethodsHandler,
  ListShippingZonesHandler,
  SaveShippingMethodHandler,
  SaveShippingZoneHandler,
} from './application/commands';
import { SHIPPING_METHOD_REPOSITORY, SHIPPING_QUERIES, SHIPPING_ZONE_REPOSITORY } from './application/ports';
import { ShippingQuoter } from './application/shipping-quoter';
import {
  ShippingBackofficeController,
  StoreUbigeosController,
} from './infrastructure/http/shipping.controllers';
import {
  PrismaShippingMethodRepository,
  PrismaShippingQueries,
  PrismaShippingZoneRepository,
} from './infrastructure/persistence/prisma-shipping';

/**
 * Cotización de envío (doc 05 §6): métodos, zonas por Ubigeo y tarifas, con fecha estimada en
 * días hábiles. Exporta el cotizador que usa el carrito. El envío físico vive en el ERP.
 */
@Module({
  imports: [CqrsModule],
  controllers: [ShippingBackofficeController, StoreUbigeosController],
  providers: [
    { provide: SHIPPING_METHOD_REPOSITORY, useClass: PrismaShippingMethodRepository },
    { provide: SHIPPING_ZONE_REPOSITORY, useClass: PrismaShippingZoneRepository },
    { provide: SHIPPING_QUERIES, useClass: PrismaShippingQueries },
    ShippingQuoter,
    SaveShippingMethodHandler,
    SaveShippingZoneHandler,
    ListShippingMethodsHandler,
    ListShippingZonesHandler,
    GetShippingZoneHandler,
  ],
  exports: [ShippingQuoter, SHIPPING_QUERIES],
})
export class ShippingModule {}

import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { InventoryModule } from '../inventory/inventory.module';
import { CUSTOMS_HANDLERS } from './application/customs-commands';
import {
  CUSTOMS_DIRECTORY,
  CUSTOMS_READ_MODEL,
  CUSTOMS_REPOSITORY,
  LANDED_COST_LIQUIDATOR,
} from './application/ports';
import { CustomsController } from './infrastructure/http/customs.controller';
import {
  PrismaCustomsDirectory,
  PrismaCustomsRepository,
  PrismaLandedCostLiquidator,
} from './infrastructure/persistence/prisma-customs';
import { PrismaCustomsReadModel } from './infrastructure/persistence/prisma-customs-read-model';

/**
 * Importaciones (doc 20): expedientes con sus OC del exterior, DAM con sus tributos y su pago,
 * gastos tomados de facturas de proveedor y liquidación que reparte el costo de la importación y
 * revaloriza el inventario (`cost_revaluation`); lo ya vendido va al costo de ventas.
 */
@Module({
  imports: [CqrsModule, InventoryModule],
  controllers: [CustomsController],
  providers: [
    { provide: CUSTOMS_REPOSITORY, useClass: PrismaCustomsRepository },
    { provide: CUSTOMS_DIRECTORY, useClass: PrismaCustomsDirectory },
    { provide: LANDED_COST_LIQUIDATOR, useClass: PrismaLandedCostLiquidator },
    { provide: CUSTOMS_READ_MODEL, useClass: PrismaCustomsReadModel },
    ...CUSTOMS_HANDLERS,
  ],
})
export class CustomsModule {}

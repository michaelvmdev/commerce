import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { InventoryModule } from '../inventory/inventory.module';
import {
  RETURN_INSPECTION,
  RETURN_RECEIPT_QUERIES,
  RETURN_RECEIPT_REPOSITORY,
  RETURN_SOURCES,
} from './application/ports';
import {
  GetReturnReceiptHandler,
  InspectReturnHandler,
  ListReturnReceiptsHandler,
  ReturnRequestedEvents,
} from './application/return-commands';
import { ReturnsController } from './infrastructure/http/returns.controller';
import {
  PrismaReturnInspection,
  PrismaReturnReceiptQueries,
  PrismaReturnReceiptRepository,
  PrismaReturnSources,
} from './infrastructure/persistence/prisma-returns';

/**
 * Devoluciones del e-commerce (doc 06 §3, doc 13 §10.2): recepción `DEV-<n>` abierta con
 * `ReturnRequested`, inspección en el almacén con entrada `customer_return` al costo con que
 * salió y `ReturnInspected` para que la tienda reembolse. La nota de crédito la emite `billing`
 * con `RefundCompleted`.
 */
@Module({
  imports: [CqrsModule, InventoryModule],
  controllers: [ReturnsController],
  providers: [
    { provide: RETURN_RECEIPT_REPOSITORY, useClass: PrismaReturnReceiptRepository },
    { provide: RETURN_SOURCES, useClass: PrismaReturnSources },
    { provide: RETURN_INSPECTION, useClass: PrismaReturnInspection },
    { provide: RETURN_RECEIPT_QUERIES, useClass: PrismaReturnReceiptQueries },
    ReturnRequestedEvents,
    InspectReturnHandler,
    ListReturnReceiptsHandler,
    GetReturnReceiptHandler,
  ],
  // `integration` entrega `ReturnRequested` a `ReturnRequestedEvents`.
  exports: [ReturnRequestedEvents],
})
export class ReturnsModule {}

import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { FilesModule } from '../files/files.module';
import {
  ExecuteInitialStockImportHandler,
  SimulateInitialStockImportHandler,
} from './application/initial-stock-import';
import {
  IMPORT_JOB_REPOSITORY,
  IMPORT_READ_MODEL,
  INITIAL_STOCK_LOOKUP,
  PRODUCT_IMPORT_LOOKUP,
} from './application/ports';
import { ExecuteProductImportHandler, SimulateProductImportHandler } from './application/product-import';
import { GetImportJobHandler, ListImportJobsHandler, ListImportRowsHandler } from './application/queries';
import { ImportsController } from './infrastructure/http/imports.controller';
import {
  PrismaImportJobRepository,
  PrismaImportReadModel,
  PrismaInitialStockLookup,
  PrismaProductImportLookup,
} from './infrastructure/persistence/prisma-imports';

/**
 * Carga inicial y masiva (doc 17 §3.9): productos (con los casos de uso de `products`) y stock
 * inicial valorizado (con el de `inventory`), siempre vía `CommandBus`: las reglas y los eventos
 * al outbox son los mismos que en el alta manual.
 */
@Module({
  imports: [CqrsModule, FilesModule],
  controllers: [ImportsController],
  providers: [
    { provide: IMPORT_JOB_REPOSITORY, useClass: PrismaImportJobRepository },
    { provide: IMPORT_READ_MODEL, useClass: PrismaImportReadModel },
    { provide: PRODUCT_IMPORT_LOOKUP, useClass: PrismaProductImportLookup },
    { provide: INITIAL_STOCK_LOOKUP, useClass: PrismaInitialStockLookup },
    SimulateProductImportHandler,
    ExecuteProductImportHandler,
    SimulateInitialStockImportHandler,
    ExecuteInitialStockImportHandler,
    ListImportJobsHandler,
    GetImportJobHandler,
    ListImportRowsHandler,
  ],
})
export class ImportsModule {}

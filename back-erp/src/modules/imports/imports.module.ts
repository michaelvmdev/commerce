import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { FilesModule } from '../files/files.module';
import { IMPORT_JOB_REPOSITORY, IMPORT_READ_MODEL, PRODUCT_IMPORT_LOOKUP } from './application/ports';
import { ExecuteProductImportHandler, SimulateProductImportHandler } from './application/product-import';
import { GetImportJobHandler, ListImportJobsHandler, ListImportRowsHandler } from './application/queries';
import { ImportsController } from './infrastructure/http/imports.controller';
import {
  PrismaImportJobRepository,
  PrismaImportReadModel,
  PrismaProductImportLookup,
} from './infrastructure/persistence/prisma-imports';

/**
 * Carga inicial y masiva (doc 17 §3.9). Por ahora, productos: crea con los mismos casos de uso
 * del módulo `products` (vía `CommandBus`), así las reglas y los eventos al outbox son los mismos.
 */
@Module({
  imports: [CqrsModule, FilesModule],
  controllers: [ImportsController],
  providers: [
    { provide: IMPORT_JOB_REPOSITORY, useClass: PrismaImportJobRepository },
    { provide: IMPORT_READ_MODEL, useClass: PrismaImportReadModel },
    { provide: PRODUCT_IMPORT_LOOKUP, useClass: PrismaProductImportLookup },
    SimulateProductImportHandler,
    ExecuteProductImportHandler,
    ListImportJobsHandler,
    GetImportJobHandler,
    ListImportRowsHandler,
  ],
})
export class ImportsModule {}

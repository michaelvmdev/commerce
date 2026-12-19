import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  DeadStockHandler,
  IgvReportHandler,
  InventoryValuationHandler,
  LossReportHandler,
  REPORT_SOURCE,
  SalesReportHandler,
} from './application/report-queries';
import { PrismaReportSource } from './infrastructure/persistence/prisma-report-source';
import { ReportsController } from './infrastructure/http/reports.controller';

/**
 * Reportes de lectura (doc 11, doc 13 §11 y §13, doc 16 §9): ventas y margen, valorización e
 * inventario sin movimiento, IGV del periodo y mermas del año. Solo consultas sobre las tablas de
 * los demás módulos; no escribe nada.
 */
@Module({
  imports: [CqrsModule],
  controllers: [ReportsController],
  providers: [
    { provide: REPORT_SOURCE, useClass: PrismaReportSource },
    SalesReportHandler,
    InventoryValuationHandler,
    DeadStockHandler,
    IgvReportHandler,
    LossReportHandler,
  ],
})
export class ReportsModule {}

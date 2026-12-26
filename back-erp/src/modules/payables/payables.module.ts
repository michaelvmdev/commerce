import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { FilesModule } from '../files/files.module';
import {
  ChangeSupplierInvoiceHandler,
  DepositDetractionHandler,
  GetSupplierInvoiceHandler,
  ListDetractionsHandler,
  ListPayablesHandler,
  ListSupplierInvoicesHandler,
  PayablesAgingHandler,
  PayablesApprovalReactor,
  RegisterForeignSupplierInvoiceHandler,
  RegisterSupplierInvoiceHandler,
  RequestSupplierInvoiceApprovalHandler,
} from './application/invoice-commands';
import { PAYABLES_DIRECTORY, PAYABLES_QUERIES, SUPPLIER_INVOICE_REPOSITORY } from './application/ports';
import { PayablesController } from './infrastructure/http/payables.controller';
import {
  PrismaPayablesDirectory,
  PrismaSupplierInvoiceRepository,
} from './infrastructure/persistence/prisma-payables';
import { PrismaPayablesQueries } from './infrastructure/persistence/prisma-payables-read';

/**
 * Cuentas por pagar (doc 14 §6, §7 y §9.2): facturas de proveedor registradas desde su XML con el
 * match de 3 vías contra la OC, aprobación de gastos sin OC y excepciones (`approvals`), factura
 * negociable, cuenta por pagar con cuotas y detracciones. Los pagos llegan con `treasury`.
 */
@Module({
  imports: [CqrsModule, FilesModule],
  controllers: [PayablesController],
  providers: [
    { provide: SUPPLIER_INVOICE_REPOSITORY, useClass: PrismaSupplierInvoiceRepository },
    { provide: PAYABLES_DIRECTORY, useClass: PrismaPayablesDirectory },
    { provide: PAYABLES_QUERIES, useClass: PrismaPayablesQueries },
    RegisterForeignSupplierInvoiceHandler,
    RegisterSupplierInvoiceHandler,
    RequestSupplierInvoiceApprovalHandler,
    ChangeSupplierInvoiceHandler,
    DepositDetractionHandler,
    PayablesApprovalReactor,
    ListSupplierInvoicesHandler,
    GetSupplierInvoiceHandler,
    ListPayablesHandler,
    PayablesAgingHandler,
    ListDetractionsHandler,
  ],
})
export class PayablesModule {}

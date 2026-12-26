import { Logger, Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { waitUntil } from '@vercel/functions';
import { AppConfig } from '../../config/app-config';
import { SalesModule } from '../sales/sales.module';
import {
  BackgroundSubmission,
  BillingOrderEvents,
  InvoiceSubmitter,
  RetryInvoiceSubmissionHandler,
} from './application/billing-commands';
import {
  BILLABLE_ORDERS,
  ELECTRONIC_INVOICING,
  INVOICE_REPOSITORY,
  ISSUER_DIRECTORY,
  SUBMISSION_TRIGGER,
  type SubmissionTrigger,
  TAX_RATES,
} from './application/ports';
import { BILLING_READ_MODEL } from './application/queries';
import {
  B2bShipmentBillingReactor,
  IssueShipmentInvoiceHandler,
  PendingShipmentInvoices,
} from './application/shipment-invoices';
import { BillingController, BillingCronController } from './infrastructure/http/billing.controller';
import { PrismaBillingReadModel } from './infrastructure/persistence/prisma-billing-read-model';
import {
  PrismaInvoiceRepository,
  PrismaIssuerDirectory,
  SalesBillableOrders,
  SettingsTaxRates,
} from './infrastructure/persistence/prisma-billing';
import { FakeElectronicInvoicing } from './infrastructure/pse/fake-electronic-invoicing';

import {
  AnnulSalesOrderInvoiceHandler,
  CreditSalesOrderLinesHandler,
  IssueSalesOrderInvoiceHandler,
} from './application/sales-order-invoices';

/**
 * Facturación electrónica SUNAT (doc 10 §2, doc 15 §5): boleta o factura al pagarse un pedido del
 * e-commerce, nota de crédito al cancelarse, serie por canal con correlativo sin huecos y envío
 * al PSE/OSE detrás de `ElectronicInvoicing` (hoy un adaptador falso: el proveedor está pendiente).
 */
@Module({
  imports: [CqrsModule, SalesModule],
  controllers: [BillingController, BillingCronController],
  providers: [
    BillingOrderEvents,
    InvoiceSubmitter,
    RetryInvoiceSubmissionHandler,
    IssueShipmentInvoiceHandler,
    IssueSalesOrderInvoiceHandler,
    AnnulSalesOrderInvoiceHandler,
    CreditSalesOrderLinesHandler,
    B2bShipmentBillingReactor,
    PendingShipmentInvoices,
    { provide: INVOICE_REPOSITORY, useClass: PrismaInvoiceRepository },
    { provide: BILLABLE_ORDERS, useClass: SalesBillableOrders },
    { provide: TAX_RATES, useClass: SettingsTaxRates },
    { provide: ISSUER_DIRECTORY, useClass: PrismaIssuerDirectory },
    { provide: ELECTRONIC_INVOICING, useClass: FakeElectronicInvoicing },
    { provide: BILLING_READ_MODEL, useClass: PrismaBillingReadModel },
    {
      provide: SUBMISSION_TRIGGER,
      inject: [AppConfig, InvoiceSubmitter],
      useFactory: (config: AppConfig, submitter: InvoiceSubmitter): SubmissionTrigger => {
        if (!config.billing.submitAfterIssue) return { trigger: () => undefined };
        const logger = new Logger('InvoiceSubmission');
        // En Vercel mantiene viva la función hasta terminar; fuera de Vercel la promesa corre sola.
        return new BackgroundSubmission(
          submitter,
          (task) => void waitUntil(task),
          (error) => logger.error(error),
        );
      },
    },
  ],
  exports: [BillingOrderEvents, ELECTRONIC_INVOICING],
})
export class BillingModule {}

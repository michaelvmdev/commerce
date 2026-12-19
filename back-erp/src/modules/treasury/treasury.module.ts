import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  COMPANY_BANK_ACCOUNTS,
  PAYMENT_BATCH_REPOSITORY,
  TREASURY_DIRECTORY,
  TREASURY_QUERIES,
} from './application/ports';
import {
  CancelPaymentBatchHandler,
  CreateCompanyBankAccountHandler,
  GetPaymentBatchHandler,
  ListCompanyBankAccountsHandler,
  ListInstallmentsToPayHandler,
  ListPaymentBatchesHandler,
  ListSupplierPaymentsHandler,
  PreparePaymentBatchHandler,
  RegisterPaymentResultHandler,
  SubmitPaymentBatchHandler,
  TreasuryApprovalReactor,
  UpdateCompanyBankAccountHandler,
} from './application/treasury-commands';
import { TreasuryController } from './infrastructure/http/treasury.controller';
import {
  PrismaCompanyBankAccounts,
  PrismaPaymentBatchRepository,
  PrismaTreasuryDirectory,
} from './infrastructure/persistence/prisma-treasury';
import { PrismaTreasuryQueries } from './infrastructure/persistence/prisma-treasury-read';

/**
 * Tesorería (doc 14 §8 y §9.1): cuentas bancarias de la empresa y pagos a proveedores en lotes con
 * control dual (`approvals`), registrados con su número de operación y la bancarización validada;
 * cada pago baja las cuotas de `payables`. Extractos y conciliación bancaria llegan después.
 */
@Module({
  imports: [CqrsModule],
  controllers: [TreasuryController],
  providers: [
    { provide: PAYMENT_BATCH_REPOSITORY, useClass: PrismaPaymentBatchRepository },
    { provide: COMPANY_BANK_ACCOUNTS, useClass: PrismaCompanyBankAccounts },
    { provide: TREASURY_DIRECTORY, useClass: PrismaTreasuryDirectory },
    { provide: TREASURY_QUERIES, useClass: PrismaTreasuryQueries },
    CreateCompanyBankAccountHandler,
    UpdateCompanyBankAccountHandler,
    PreparePaymentBatchHandler,
    SubmitPaymentBatchHandler,
    CancelPaymentBatchHandler,
    RegisterPaymentResultHandler,
    TreasuryApprovalReactor,
    ListCompanyBankAccountsHandler,
    ListInstallmentsToPayHandler,
    ListPaymentBatchesHandler,
    GetPaymentBatchHandler,
    ListSupplierPaymentsHandler,
  ],
})
export class TreasuryModule {}

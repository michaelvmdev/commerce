import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  COMPANY_BANK_ACCOUNTS,
  PAYMENT_BATCH_REPOSITORY,
  TREASURY_DIRECTORY,
  TREASURY_QUERIES,
} from './application/ports';
import {
  AutoMatchStatementHandler,
  BANK_STATEMENTS,
  DeleteBankStatementHandler,
  GetBankStatementHandler,
  ImportBankStatementHandler,
  LineCandidatesHandler,
  ListBankStatementsHandler,
  RECONCILIATION_QUERIES,
  ReconcileStatementLineHandler,
  SETTLEMENT_DEPOSITS,
  UndoLineReconciliationHandler,
} from './application/reconciliation';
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
import { ReconciliationController } from './infrastructure/http/reconciliation.controller';
import { TreasuryController } from './infrastructure/http/treasury.controller';
import {
  CommandBusSettlementDeposits,
  PrismaBankStatements,
  PrismaReconciliationQueries,
} from './infrastructure/persistence/prisma-reconciliation';
import {
  PrismaCompanyBankAccounts,
  PrismaPaymentBatchRepository,
  PrismaTreasuryDirectory,
} from './infrastructure/persistence/prisma-treasury';
import { PrismaTreasuryQueries } from './infrastructure/persistence/prisma-treasury-read';

/**
 * Tesorería (doc 14 §8 y §9.1): cuentas bancarias de la empresa y pagos a proveedores en lotes con
 * control dual (`approvals`), registrados con su número de operación y la bancarización validada;
 * cada pago baja las cuotas de `payables`. Extractos bancarios y conciliación (§8.5): confirma los
 * pagos, cierra el depósito de las liquidaciones de Culqi y cruza los depósitos de detracciones.
 */
@Module({
  imports: [CqrsModule],
  controllers: [TreasuryController, ReconciliationController],
  providers: [
    { provide: PAYMENT_BATCH_REPOSITORY, useClass: PrismaPaymentBatchRepository },
    { provide: COMPANY_BANK_ACCOUNTS, useClass: PrismaCompanyBankAccounts },
    { provide: TREASURY_DIRECTORY, useClass: PrismaTreasuryDirectory },
    { provide: TREASURY_QUERIES, useClass: PrismaTreasuryQueries },
    { provide: BANK_STATEMENTS, useClass: PrismaBankStatements },
    { provide: SETTLEMENT_DEPOSITS, useClass: CommandBusSettlementDeposits },
    { provide: RECONCILIATION_QUERIES, useClass: PrismaReconciliationQueries },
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
    ImportBankStatementHandler,
    AutoMatchStatementHandler,
    ReconcileStatementLineHandler,
    UndoLineReconciliationHandler,
    DeleteBankStatementHandler,
    ListBankStatementsHandler,
    GetBankStatementHandler,
    LineCandidatesHandler,
  ],
})
export class TreasuryModule {}

import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  ClosePeriodHandler,
  CreateAccountHandler,
  GenerateJournalEntriesHandler,
  GetEntryHandler,
  JournalExportHandler,
  ListAccountsHandler,
  ListDeterminationsHandler,
  ListEntriesHandler,
  ListPendingHandler,
  ListPeriodsHandler,
  ListRulesHandler,
  ReopenPeriodHandler,
  ReverseEntryHandler,
  SaveDeterminationHandler,
  SaveRuleHandler,
  TrialBalanceHandler,
  UpdateAccountHandler,
} from './application/accounting';
import {
  CancelManualEntryHandler,
  ClosingChecklistBuilder,
  CreateManualEntryHandler,
  GetClosingChecklistHandler,
  GetManualEntryHandler,
  ImportManualEntryHandler,
  ListManualEntriesHandler,
  ManualEntryApprovalReactor,
  PostManualEntryHandler,
  RevalueForeignCurrencyHandler,
  SubmitManualEntryHandler,
  UpdateManualEntryHandler,
} from './application/closing';
import {
  ACCOUNTING_CONFIG,
  ACCOUNTING_PERIODS,
  ACCOUNTING_QUERIES,
  CLOSING_FACTS,
  FX_LEDGER,
  JOURNAL_BOOK,
  MANUAL_ENTRIES,
  POSTING_ISSUES,
  POSTING_SOURCES,
} from './application/ports';
import {
  ExportPleHandler,
  FINANCIAL_REPORTS,
  GetAccountAnalysisHandler,
  GetFinancialStatementHandler,
  GetLedgerHandler,
  GetStatementDefinitionHandler,
  ReplaceStatementDefinitionHandler,
} from './application/reporting';
import { AccountingMaintenanceController } from './infrastructure/http/accounting-maintenance.controller';
import { AccountingController } from './infrastructure/http/accounting.controller';
import { ClosingController } from './infrastructure/http/closing.controller';
import { AccountingReportingController } from './infrastructure/http/reporting.controller';
import {
  PrismaAccountingConfig,
  PrismaAccountingPeriods,
  PrismaAccountingQueries,
  PrismaJournalBook,
  PrismaPostingIssues,
} from './infrastructure/persistence/prisma-accounting';
import {
  PrismaClosingFacts,
  PrismaFxLedger,
  PrismaManualEntries,
} from './infrastructure/persistence/prisma-closing';
import { PrismaPostingSources } from './infrastructure/persistence/prisma-posting-sources';
import { PrismaFinancialReports } from './infrastructure/persistence/prisma-reporting';

/**
 * Contabilidad fase A (doc 16, decisiones §15): asientos automáticos desde los documentos de los
 * demás módulos con reglas de contabilización configurables, extornos, asientos manuales aprobados
 * por otra persona (ajustes, apertura y planilla), diferencia de cambio de cierre, cierre mensual con
 * lista de verificación y bloqueo, y la exportación para el contador. Fase B: libro mayor, análisis de
 * cuenta, estados financieros con mapeo editable y libros del PLE. Solo lee las tablas de los
 * demás módulos; escribe las suyas.
 */
@Module({
  imports: [CqrsModule],
  controllers: [
    AccountingController,
    ClosingController,
    AccountingMaintenanceController,
    AccountingReportingController,
  ],
  providers: [
    { provide: ACCOUNTING_CONFIG, useClass: PrismaAccountingConfig },
    { provide: POSTING_SOURCES, useClass: PrismaPostingSources },
    { provide: JOURNAL_BOOK, useClass: PrismaJournalBook },
    { provide: POSTING_ISSUES, useClass: PrismaPostingIssues },
    { provide: ACCOUNTING_PERIODS, useClass: PrismaAccountingPeriods },
    { provide: ACCOUNTING_QUERIES, useClass: PrismaAccountingQueries },
    { provide: MANUAL_ENTRIES, useClass: PrismaManualEntries },
    { provide: FX_LEDGER, useClass: PrismaFxLedger },
    { provide: CLOSING_FACTS, useClass: PrismaClosingFacts },
    { provide: FINANCIAL_REPORTS, useClass: PrismaFinancialReports },
    ClosingChecklistBuilder,
    GenerateJournalEntriesHandler,
    ListPendingHandler,
    ListEntriesHandler,
    GetEntryHandler,
    ReverseEntryHandler,
    ListPeriodsHandler,
    ClosePeriodHandler,
    ReopenPeriodHandler,
    ListAccountsHandler,
    CreateAccountHandler,
    UpdateAccountHandler,
    ListRulesHandler,
    SaveRuleHandler,
    ListDeterminationsHandler,
    SaveDeterminationHandler,
    TrialBalanceHandler,
    JournalExportHandler,
    CreateManualEntryHandler,
    ImportManualEntryHandler,
    UpdateManualEntryHandler,
    SubmitManualEntryHandler,
    PostManualEntryHandler,
    CancelManualEntryHandler,
    ListManualEntriesHandler,
    GetManualEntryHandler,
    ManualEntryApprovalReactor,
    RevalueForeignCurrencyHandler,
    GetClosingChecklistHandler,
    GetFinancialStatementHandler,
    GetStatementDefinitionHandler,
    ReplaceStatementDefinitionHandler,
    GetLedgerHandler,
    GetAccountAnalysisHandler,
    ExportPleHandler,
  ],
})
export class AccountingModule {}

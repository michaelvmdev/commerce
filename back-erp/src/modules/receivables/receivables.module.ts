import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  CLOSING_FACTS,
  DAILY_CLOSING_REPOSITORY,
  PSP_RECEIVABLE_REPOSITORY,
  RECEIVABLES_POLICY,
  RECEIVABLES_READ_MODEL,
  SETTLEMENT_MATCHING,
  SETTLEMENT_REPOSITORY,
} from './application/ports';
import {
  CloseDailyClosingHandler,
  DepositSettlementHandler,
  GetDailyClosingHandler,
  ReceivableEvents,
  RegisterSettlementHandler,
  RematchSettlementHandler,
  RunDailyClosingHandler,
} from './application/receivables-commands';
import {
  GetReceivableHandler,
  GetSettlementHandler,
  ListDailyClosingsHandler,
  ListReceivablesHandler,
  ListSettlementsHandler,
} from './application/receivables-queries';
import {
  ReceivablesController,
  ReceivablesCronController,
} from './infrastructure/http/receivables.controller';
import {
  PrismaDailyClosings,
  PrismaPspReceivables,
  PrismaSettlements,
  SettingsReceivablesPolicy,
} from './infrastructure/persistence/prisma-receivables';
import {
  PrismaClosingFacts,
  PrismaReceivablesReadModel,
} from './infrastructure/persistence/prisma-receivables-read';

/**
 * Cobros de Culqi (doc 15 §6.1, §8.3 y §10): cuenta por cobrar a la pasarela por cada cargo
 * (`OrderPaid`), bajada por los reembolsos (`RefundCompleted`), liquidaciones cruzadas con ellas y
 * cierre diario de ventas. Cobros B2B, cobranza y castigos llegan con las ventas B2B (fase 5).
 */
@Module({
  imports: [CqrsModule],
  controllers: [ReceivablesController, ReceivablesCronController],
  providers: [
    ReceivableEvents,
    RegisterSettlementHandler,
    RematchSettlementHandler,
    DepositSettlementHandler,
    RunDailyClosingHandler,
    CloseDailyClosingHandler,
    GetDailyClosingHandler,
    ListReceivablesHandler,
    GetReceivableHandler,
    ListSettlementsHandler,
    GetSettlementHandler,
    ListDailyClosingsHandler,
    PrismaSettlements,
    { provide: PSP_RECEIVABLE_REPOSITORY, useClass: PrismaPspReceivables },
    { provide: SETTLEMENT_REPOSITORY, useExisting: PrismaSettlements },
    { provide: SETTLEMENT_MATCHING, useExisting: PrismaSettlements },
    { provide: DAILY_CLOSING_REPOSITORY, useClass: PrismaDailyClosings },
    { provide: CLOSING_FACTS, useClass: PrismaClosingFacts },
    { provide: RECEIVABLES_POLICY, useClass: SettingsReceivablesPolicy },
    { provide: RECEIVABLES_READ_MODEL, useClass: PrismaReceivablesReadModel },
  ],
  exports: [ReceivableEvents],
})
export class ReceivablesModule {}

import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  ApplyCustomerReceiptHandler,
  GetCustomerAgingHandler,
  GetCustomerReceiptHandler,
  GetCustomerReceivableHandler,
  ListCustomerReceiptsHandler,
  ListCustomerReceivablesHandler,
  RecordCollectionActionHandler,
  RegisterCustomerReceiptHandler,
  RunDunningHandler,
} from './application/collections-commands';
import {
  BANCARIZACION_THRESHOLD,
  COLLECTIONS_READ_MODEL,
  CUSTOMER_COLLECTIONS,
} from './application/collections-ports';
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
  CollectionsController,
  CollectionsCronController,
} from './infrastructure/http/collections.controller';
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
  PrismaCollectionsReadModel,
  PrismaCustomerCollections,
  SettingsBancarizacionThreshold,
} from './infrastructure/persistence/prisma-customer-collections';
import {
  PrismaClosingFacts,
  PrismaReceivablesReadModel,
} from './infrastructure/persistence/prisma-receivables-read';

import {
  CreditMarketplaceReceivableHandler,
  CreditPspChargeHandler,
  OpenMarketplaceReceivableHandler,
} from './application/marketplace-receivables';
/**
 * Cobros de Culqi (doc 15 §6.1, §8.3 y §10): cuenta por cobrar a la pasarela por cada cargo
 * (`OrderPaid`), bajada por los reembolsos (`RefundCompleted`), liquidaciones cruzadas con ellas y
 * cierre diario de ventas; y de clientes B2B (fase 5): cuenta por cobrar con cuotas creada con la
 * factura, cobros y su aplicación, partidas por identificar, antigüedad y secuencia de cobranza.
 */
@Module({
  imports: [CqrsModule],
  controllers: [
    CollectionsController,
    ReceivablesController,
    ReceivablesCronController,
    CollectionsCronController,
  ],
  providers: [
    ReceivableEvents,
    OpenMarketplaceReceivableHandler,
    CreditMarketplaceReceivableHandler,
    CreditPspChargeHandler,
    RegisterCustomerReceiptHandler,
    ApplyCustomerReceiptHandler,
    RecordCollectionActionHandler,
    RunDunningHandler,
    ListCustomerReceivablesHandler,
    GetCustomerReceivableHandler,
    GetCustomerAgingHandler,
    ListCustomerReceiptsHandler,
    GetCustomerReceiptHandler,
    { provide: CUSTOMER_COLLECTIONS, useClass: PrismaCustomerCollections },
    { provide: COLLECTIONS_READ_MODEL, useClass: PrismaCollectionsReadModel },
    { provide: BANCARIZACION_THRESHOLD, useClass: SettingsBancarizacionThreshold },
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

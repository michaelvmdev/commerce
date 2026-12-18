import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { type Clock } from '@commerce/kernel';
import { AppConfig } from '../../config/app-config';
import { CLOCK } from '../../shared/application/tokens';
import { CustomersModule } from '../customers/customers.module';
import { OrdersModule } from '../orders/orders.module';
import {
  GetPaymentSettingsHandler,
  HandlePaymentWebhookHandler,
  ListOrderPaymentsHandler,
  PayOrderHandler,
  RefundOrderHandler,
  SyncPaymentHandler,
} from './application/payment-commands';
import {
  ListDisputesHandler,
  OpenDisputeHandler,
  ResolveDisputeHandler,
  SubmitDisputeEvidenceHandler,
} from './application/dispute-commands';
import {
  DISPUTE_QUERIES,
  PAYMENT_GATEWAY,
  PAYMENT_RECONCILIATIONS,
  PAYMENT_REPOSITORY,
  type PaymentGateway,
  RECONCILIATION_SOURCE,
  STOCK_RESERVATIONS,
  type StockReservations,
  WEBHOOK_INBOX,
} from './application/ports';
import {
  GetPaymentReconciliationHandler,
  ListPaymentReconciliationsHandler,
  ReviewPaymentReconciliationHandler,
  RunPaymentReconciliationHandler,
} from './application/reconciliation-commands';
import { PaymentSettlement } from './application/settlement';
import { CulqiPaymentGateway, DisabledPaymentGateway } from './infrastructure/culqi/culqi-payment-gateway';
import { ErpStockReservations, SkippedStockReservations } from './infrastructure/erp/erp-stock-reservations';
import {
  BackofficePaymentsController,
  CulqiWebhookController,
  StoreOrderPaymentsController,
  StorePaymentsController,
} from './infrastructure/http/payments.controllers';
import {
  BackofficePaymentReconciliationsController,
  PaymentsMaintenanceController,
} from './infrastructure/http/reconciliation.controllers';
import { PrismaDisputeQueries } from './infrastructure/persistence/prisma-dispute-queries';
import {
  PrismaPaymentReconciliations,
  PrismaReconciliationSource,
} from './infrastructure/persistence/prisma-reconciliations';
import { PrismaPaymentRepository, PrismaWebhookInbox } from './infrastructure/persistence/prisma-payments';

/**
 * Pagos (doc 04): cobro con Culqi (token de tarjeta o Yape, 3DS), webhook verificado consultando
 * el cargo, devoluciones, contracargos y conciliación. Nunca recibe ni guarda datos de tarjeta.
 */
@Module({
  imports: [CqrsModule, CustomersModule, OrdersModule],
  controllers: [
    StorePaymentsController,
    StoreOrderPaymentsController,
    CulqiWebhookController,
    BackofficePaymentsController,
    BackofficePaymentReconciliationsController,
    PaymentsMaintenanceController,
  ],
  providers: [
    {
      provide: PAYMENT_GATEWAY,
      inject: [AppConfig],
      useFactory: (config: AppConfig): PaymentGateway =>
        config.culqi.keys === null
          ? new DisabledPaymentGateway()
          : new CulqiPaymentGateway(config.culqi.keys),
    },
    {
      provide: STOCK_RESERVATIONS,
      inject: [AppConfig, CLOCK],
      useFactory: (config: AppConfig, clock: Clock): StockReservations =>
        config.stockReservations === null
          ? new SkippedStockReservations()
          : new ErpStockReservations(config.stockReservations.url, config.stockReservations.secret, clock),
    },
    { provide: PAYMENT_REPOSITORY, useClass: PrismaPaymentRepository },
    { provide: WEBHOOK_INBOX, useClass: PrismaWebhookInbox },
    { provide: DISPUTE_QUERIES, useClass: PrismaDisputeQueries },
    { provide: RECONCILIATION_SOURCE, useClass: PrismaReconciliationSource },
    { provide: PAYMENT_RECONCILIATIONS, useClass: PrismaPaymentReconciliations },
    PaymentSettlement,
    GetPaymentSettingsHandler,
    PayOrderHandler,
    HandlePaymentWebhookHandler,
    ListOrderPaymentsHandler,
    RefundOrderHandler,
    SyncPaymentHandler,
    OpenDisputeHandler,
    SubmitDisputeEvidenceHandler,
    ResolveDisputeHandler,
    ListDisputesHandler,
    RunPaymentReconciliationHandler,
    ReviewPaymentReconciliationHandler,
    ListPaymentReconciliationsHandler,
    GetPaymentReconciliationHandler,
  ],
  // `returns` consulta los reembolsos de cada devolución.
  exports: [PAYMENT_REPOSITORY],
})
export class PaymentsModule {}

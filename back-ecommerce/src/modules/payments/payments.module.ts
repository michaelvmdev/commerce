import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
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
import { PAYMENT_GATEWAY, PAYMENT_REPOSITORY, type PaymentGateway, WEBHOOK_INBOX } from './application/ports';
import { PaymentSettlement } from './application/settlement';
import { CulqiPaymentGateway, DisabledPaymentGateway } from './infrastructure/culqi/culqi-payment-gateway';
import {
  BackofficePaymentsController,
  CulqiWebhookController,
  StoreOrderPaymentsController,
  StorePaymentsController,
} from './infrastructure/http/payments.controllers';
import { PrismaPaymentRepository, PrismaWebhookInbox } from './infrastructure/persistence/prisma-payments';

/**
 * Pagos (doc 04): cobro con Culqi (token de tarjeta o Yape, 3DS), webhook verificado consultando
 * el cargo, devoluciones y conciliación. Nunca recibe ni guarda datos de tarjeta.
 */
@Module({
  imports: [CqrsModule, CustomersModule, OrdersModule],
  controllers: [
    StorePaymentsController,
    StoreOrderPaymentsController,
    CulqiWebhookController,
    BackofficePaymentsController,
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
    { provide: PAYMENT_REPOSITORY, useClass: PrismaPaymentRepository },
    { provide: WEBHOOK_INBOX, useClass: PrismaWebhookInbox },
    PaymentSettlement,
    GetPaymentSettingsHandler,
    PayOrderHandler,
    HandlePaymentWebhookHandler,
    ListOrderPaymentsHandler,
    RefundOrderHandler,
    SyncPaymentHandler,
  ],
})
export class PaymentsModule {}

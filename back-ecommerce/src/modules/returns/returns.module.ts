import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import { CustomersModule } from '../customers/customers.module';
import { ORDER_ACCESS_LINKS, type OrderAccessLinks } from '../orders/application/ports';
import { OrdersModule } from '../orders/orders.module';
import { PaymentsModule } from '../payments/payments.module';
import { RETURN_QUERIES, RETURN_REASONS, RETURN_REFUNDS, RETURN_REPOSITORY } from './application/ports';
import {
  CancelReturnHandler,
  DecideReturnHandler,
  GetReturnHandler,
  GetReturnOptionsHandler,
  ListOrderReturnsHandler,
  ListReturnsHandler,
  RefundReturnHandler,
  RequestReturnHandler,
  ReturnInspectedEvents,
  ReturnRefundSucceededHandler,
  ReturnResolution,
} from './application/return-commands';
import {
  RETURN_NOTIFICATION_SETTINGS,
  type ReturnNotificationSettings,
  ReturnNotifications,
} from './application/return-notifications';
import {
  BackofficeReturnsController,
  StoreReturnsController,
} from './infrastructure/http/returns.controllers';
import { PaymentsReturnRefunds } from './infrastructure/payments/payments-return-refunds';
import {
  PrismaReturnQueries,
  PrismaReturnReasons,
  PrismaReturnRepository,
} from './infrastructure/persistence/prisma-returns';

/**
 * Devoluciones de la tienda (RMA, doc 06 §3): solicitud del cliente sobre lo entregado dentro del
 * plazo, aprobación (automática o por el personal), `ReturnRequested` al ERP, inspección del ERP
 * (`ReturnInspected`), reembolso por Culqi con `payments` y `RefundCompleted` para la nota de
 * crédito.
 */
@Module({
  imports: [CqrsModule, CustomersModule, OrdersModule, PaymentsModule],
  controllers: [StoreReturnsController, BackofficeReturnsController],
  providers: [
    { provide: RETURN_REPOSITORY, useClass: PrismaReturnRepository },
    { provide: RETURN_REASONS, useClass: PrismaReturnReasons },
    { provide: RETURN_QUERIES, useClass: PrismaReturnQueries },
    { provide: RETURN_REFUNDS, useClass: PaymentsReturnRefunds },
    {
      provide: RETURN_NOTIFICATION_SETTINGS,
      inject: [AppConfig, ORDER_ACCESS_LINKS],
      useFactory: (config: AppConfig, links: OrderAccessLinks): ReturnNotificationSettings => ({
        storefrontUrl: config.customerAuth.storefrontUrl,
        guestOrderToken: (orderId) => links.token(orderId),
      }),
    },
    ReturnNotifications,
    ReturnResolution,
    GetReturnOptionsHandler,
    RequestReturnHandler,
    ListOrderReturnsHandler,
    CancelReturnHandler,
    ListReturnsHandler,
    GetReturnHandler,
    DecideReturnHandler,
    RefundReturnHandler,
    ReturnRefundSucceededHandler,
    ReturnInspectedEvents,
  ],
  // `integration` entrega `ReturnInspected` a `ReturnInspectedEvents`.
  exports: [ReturnInspectedEvents],
})
export class ReturnsModule {}

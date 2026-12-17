import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import { CartModule } from '../cart/cart.module';
import { CustomersModule } from '../customers/customers.module';
import { PlaceOrderHandler } from './application/checkout';
import {
  CancelOrderHandler,
  ExpireOrdersHandler,
  GetOrderHandler,
  ListOrdersHandler,
} from './application/order-commands';
import {
  GetOrderDocumentsHandler,
  ORDER_DOCUMENT_STORE,
  OrderDocumentEvents,
} from './application/order-documents';
import {
  CHECKOUT_CARTS,
  CHECKOUT_DIRECTORY,
  GUEST_ORDER_ACCESS,
  ORDER_QUERIES,
  ORDER_REPOSITORY,
} from './application/ports';
import {
  BackofficeOrdersController,
  OrderMaintenanceController,
  StoreCheckoutController,
  StoreOrdersController,
} from './infrastructure/http/orders.controllers';
import {
  CartAccessCheckoutCarts,
  CartTokenGuestOrderAccess,
} from './infrastructure/persistence/cart-adapters';
import {
  PrismaCheckoutDirectory,
  PrismaOrderQueries,
  PrismaOrderRepository,
} from './infrastructure/persistence/prisma-orders';
import { PrismaOrderDocumentStore } from './infrastructure/persistence/prisma-order-documents';
import {
  ORDER_NOTIFICATION_SETTINGS,
  type OrderNotificationSettings,
  OrderNotifications,
} from './application/order-notifications';

/**
 * Checkout y pedidos (docs 04 y 05): pedido con snapshots y 3 estados, Idempotency-Key, reserva
 * de canjes de promociones, cancelación y vencimiento de pedidos impagos, y los comprobantes
 * electrónicos que emite el ERP (`InvoiceIssued`). El cobro vive en `payments`.
 */
@Module({
  imports: [CqrsModule, CartModule, CustomersModule],
  controllers: [
    StoreCheckoutController,
    StoreOrdersController,
    BackofficeOrdersController,
    OrderMaintenanceController,
  ],
  providers: [
    PrismaOrderRepository,
    { provide: ORDER_REPOSITORY, useExisting: PrismaOrderRepository },
    { provide: ORDER_QUERIES, useClass: PrismaOrderQueries },
    { provide: CHECKOUT_DIRECTORY, useClass: PrismaCheckoutDirectory },
    { provide: CHECKOUT_CARTS, useClass: CartAccessCheckoutCarts },
    { provide: GUEST_ORDER_ACCESS, useClass: CartTokenGuestOrderAccess },
    {
      provide: ORDER_NOTIFICATION_SETTINGS,
      inject: [AppConfig],
      useFactory: (config: AppConfig): OrderNotificationSettings => ({
        storefrontUrl: config.customerAuth.storefrontUrl,
      }),
    },
    OrderNotifications,
    PlaceOrderHandler,
    GetOrderHandler,
    ListOrdersHandler,
    CancelOrderHandler,
    ExpireOrdersHandler,
    { provide: ORDER_DOCUMENT_STORE, useClass: PrismaOrderDocumentStore },
    OrderDocumentEvents,
    GetOrderDocumentsHandler,
  ],
  // `payments` guarda el pedido en la misma transacción que el pago y avisa al cliente;
  // `integration` entrega los `InvoiceIssued` del ERP a `OrderDocumentEvents`.
  exports: [
    ORDER_REPOSITORY,
    GUEST_ORDER_ACCESS,
    PrismaOrderRepository,
    OrderNotifications,
    OrderDocumentEvents,
  ],
})
export class OrdersModule {}

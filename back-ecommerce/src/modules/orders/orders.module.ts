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
import {
  ORDER_NOTIFICATION_SETTINGS,
  type OrderNotificationSettings,
  OrderNotifications,
} from './application/order-notifications';

/**
 * Checkout y pedidos (docs 04 y 05): pedido con snapshots y 3 estados, Idempotency-Key, reserva
 * de canjes de promociones, cancelación y vencimiento de pedidos impagos. El cobro vive en
 * `payments` y la reserva de stock en el ERP llega con la fase 3.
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
  ],
  // `payments` guarda el pedido en la misma transacción que el pago y avisa al cliente.
  exports: [ORDER_REPOSITORY, GUEST_ORDER_ACCESS, PrismaOrderRepository, OrderNotifications],
})
export class OrdersModule {}

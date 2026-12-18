import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import { CartModule } from '../cart/cart.module';
import { CustomersModule } from '../customers/customers.module';
import { PlaceOrderHandler } from './application/checkout';
import {
  CancelOrderHandler,
  CompleteOrdersHandler,
  ExpireOrdersHandler,
  GetOrderHandler,
  ListOrdersHandler,
} from './application/order-commands';
import {
  GetOrderDocumentsHandler,
  ORDER_DOCUMENT_STORE,
  OrderDocumentEmailSentLaterHandler,
  OrderDocumentEvents,
} from './application/order-documents';
import {
  GetOrderShipmentsHandler,
  ORDER_SHIPMENT_STORE,
  OrderShipmentEvents,
} from './application/order-shipments';
import {
  CHECKOUT_CARTS,
  CHECKOUT_DIRECTORY,
  GUEST_ORDER_ACCESS,
  ORDER_COMPLETION_CANDIDATES,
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
import { PrismaOrderCompletionCandidates } from './infrastructure/persistence/prisma-order-completion';
import { PrismaOrderDocumentStore } from './infrastructure/persistence/prisma-order-documents';
import { PrismaOrderShipmentStore } from './infrastructure/persistence/prisma-order-shipments';
import {
  ORDER_NOTIFICATION_SETTINGS,
  type OrderNotificationSettings,
  OrderNotifications,
} from './application/order-notifications';

/**
 * Checkout y pedidos (docs 04 y 05): pedido con snapshots y 3 estados, Idempotency-Key, reserva
 * de canjes de promociones, cancelación y vencimiento de pedidos impagos, cierre (`completed`)
 * al vencer el plazo de devolución tras la entrega, y lo que informa el
 * ERP: comprobantes electrónicos (`InvoiceIssued`) y despachos con su entrega
 * (`ShipmentDispatched`/`ShipmentDelivered`). El cobro vive en `payments`.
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
    { provide: ORDER_COMPLETION_CANDIDATES, useClass: PrismaOrderCompletionCandidates },
    CompleteOrdersHandler,
    { provide: ORDER_DOCUMENT_STORE, useClass: PrismaOrderDocumentStore },
    OrderDocumentEvents,
    OrderDocumentEmailSentLaterHandler,
    GetOrderDocumentsHandler,
    { provide: ORDER_SHIPMENT_STORE, useClass: PrismaOrderShipmentStore },
    OrderShipmentEvents,
    GetOrderShipmentsHandler,
  ],
  // `payments` guarda el pedido en la misma transacción que el pago y avisa al cliente;
  // `integration` entrega `InvoiceIssued` a `OrderDocumentEvents` y los despachos a
  // `OrderShipmentEvents`; `returns` lee los despachos entregados.
  exports: [
    ORDER_REPOSITORY,
    GUEST_ORDER_ACCESS,
    PrismaOrderRepository,
    OrderNotifications,
    OrderDocumentEvents,
    OrderShipmentEvents,
    ORDER_SHIPMENT_STORE,
  ],
})
export class OrdersModule {}

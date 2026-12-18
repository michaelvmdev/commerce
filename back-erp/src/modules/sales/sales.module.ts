import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { InventoryModule } from '../inventory/inventory.module';
import { CustomerPrivacyEvents, SALES_PRIVACY } from './application/customer-privacy';
import { SALES_FULFILLMENT, SHIPMENT_TRACKING } from './application/ports';
import { SALES_READ_MODEL } from './application/queries';
import {
  AllocateSalesOrderHandler,
  DispatchSalesOrderHandler,
  SalesOrderEvents,
} from './application/sales-commands';
import {
  CreateCarrierHandler,
  ListCarriersHandler,
  MarkShipmentDeliveredHandler,
  UpdateCarrierHandler,
} from './application/shipment-commands';
import { CARRIER_REPOSITORY, SALES_ORDER_REPOSITORY } from './domain/repositories';
import { SalesController } from './infrastructure/http/sales.controller';
import { PrismaSalesReadModel } from './infrastructure/persistence/prisma-sales-read-model';
import {
  PrismaCarrierRepository,
  PrismaSalesFulfillment,
  PrismaSalesOrderRepository,
  PrismaShipmentTracking,
} from './infrastructure/persistence/prisma-sales';
import { PrismaSalesPrivacy } from './infrastructure/persistence/prisma-sales-privacy';

/**
 * Ventas (doc 15): pedidos de venta del e-commerce creados con `OrderPaid`, asignados a almacén
 * por inventario y despachados con la salida por venta; la entrega se registra a mano y ambos
 * hitos se publican a la tienda (`ShipmentDispatched`/`ShipmentDelivered`). Cotizaciones, B2B y
 * crédito llegan en la fase 5. El comprobante lo emite `billing` con el mismo `OrderPaid`.
 * `CustomerAnonymized` (derecho de cancelación en la tienda) anonimiza lo no fiscal.
 */
@Module({
  imports: [CqrsModule, InventoryModule],
  controllers: [SalesController],
  providers: [
    SalesOrderEvents,
    CustomerPrivacyEvents,
    AllocateSalesOrderHandler,
    DispatchSalesOrderHandler,
    MarkShipmentDeliveredHandler,
    ListCarriersHandler,
    CreateCarrierHandler,
    UpdateCarrierHandler,
    { provide: SHIPMENT_TRACKING, useClass: PrismaShipmentTracking },
    { provide: CARRIER_REPOSITORY, useClass: PrismaCarrierRepository },
    { provide: SALES_ORDER_REPOSITORY, useClass: PrismaSalesOrderRepository },
    { provide: SALES_FULFILLMENT, useClass: PrismaSalesFulfillment },
    { provide: SALES_READ_MODEL, useClass: PrismaSalesReadModel },
    { provide: SALES_PRIVACY, useClass: PrismaSalesPrivacy },
  ],
  exports: [SalesOrderEvents, CustomerPrivacyEvents, SALES_ORDER_REPOSITORY],
})
export class SalesModule {}

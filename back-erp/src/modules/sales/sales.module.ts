import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { InventoryModule } from '../inventory/inventory.module';
import {
  AcceptQuoteHandler,
  CancelB2bOrderHandler,
  CreateB2bCustomerHandler,
  CreateQuoteHandler,
  ExpireQuotesHandler,
  RejectQuoteHandler,
  RequestCustomerCreditHandler,
  SalesApprovalReactor,
  SetB2bCustomerBlockedHandler,
  SetCollectionsHoldHandler,
  SubmitQuoteHandler,
  SuspendCustomerCreditHandler,
  UpdateB2bCustomerHandler,
  UpdateQuoteHandler,
} from './application/b2b-commands';
import {
  B2B_CUSTOMER_REPOSITORY,
  B2B_DIRECTORY,
  B2B_READ_MODEL,
  CREDIT_LEDGER,
  QUOTE_CONVERSION,
  QUOTE_REPOSITORY,
} from './application/b2b-ports';
import { GetB2bCustomerHandler, GetQuoteHandler } from './application/b2b-queries';
import { CustomerPrivacyEvents, SALES_PRIVACY } from './application/customer-privacy';
import {
  CancelMarketplaceSalesOrderHandler,
  CreateMarketplaceSalesOrderHandler,
} from './application/marketplace-orders';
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
import { B2bController, SalesMaintenanceController } from './infrastructure/http/b2b.controller';
import { SalesController } from './infrastructure/http/sales.controller';
import {
  PrismaB2bCustomerRepository,
  PrismaB2bDirectory,
  PrismaB2bReadModel,
  PrismaCreditLedger,
  PrismaQuoteConversion,
  PrismaQuoteRepository,
} from './infrastructure/persistence/prisma-b2b';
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
 * hitos se publican a la tienda (`ShipmentDispatched`/`ShipmentDelivered`). Venta directa B2B:
 * clientes con crédito aprobado, cotizaciones y pedidos `VD-` con control de crédito (doc 15 §2–§4).
 * El comprobante lo emite `billing` con el mismo `OrderPaid`.
 * `CustomerAnonymized` (derecho de cancelación en la tienda) anonimiza lo no fiscal.
 */
@Module({
  imports: [CqrsModule, InventoryModule],
  controllers: [SalesController, B2bController, SalesMaintenanceController],
  providers: [
    SalesOrderEvents,
    CustomerPrivacyEvents,
    CreateMarketplaceSalesOrderHandler,
    CancelMarketplaceSalesOrderHandler,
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
    CreateB2bCustomerHandler,
    UpdateB2bCustomerHandler,
    SetB2bCustomerBlockedHandler,
    SetCollectionsHoldHandler,
    RequestCustomerCreditHandler,
    SuspendCustomerCreditHandler,
    CreateQuoteHandler,
    UpdateQuoteHandler,
    SubmitQuoteHandler,
    RejectQuoteHandler,
    AcceptQuoteHandler,
    ExpireQuotesHandler,
    CancelB2bOrderHandler,
    SalesApprovalReactor,
    GetB2bCustomerHandler,
    GetQuoteHandler,
    { provide: B2B_CUSTOMER_REPOSITORY, useClass: PrismaB2bCustomerRepository },
    { provide: QUOTE_REPOSITORY, useClass: PrismaQuoteRepository },
    { provide: B2B_DIRECTORY, useClass: PrismaB2bDirectory },
    { provide: CREDIT_LEDGER, useClass: PrismaCreditLedger },
    { provide: QUOTE_CONVERSION, useClass: PrismaQuoteConversion },
    { provide: B2B_READ_MODEL, useClass: PrismaB2bReadModel },
  ],
  exports: [SalesOrderEvents, CustomerPrivacyEvents, SALES_ORDER_REPOSITORY],
})
export class SalesModule {}

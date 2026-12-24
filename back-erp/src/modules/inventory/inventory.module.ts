import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import {
  AddLocationHandler,
  CreateInventoryDocumentHandler,
  CreateWarehouseHandler,
  InventoryApprovalReactor,
  UpdateWarehouseHandler,
} from './application/inventory-commands';
import { INVENTORY_READ_MODEL } from './application/queries';
import {
  AllocateOrderStockHandler,
  ReleaseOrderStockHandler,
  ExpireReservationsHandler,
  InventoryOrderEvents,
  ReserveStockHandler,
} from './application/reservation-commands';
import {
  INVENTORY_DOCUMENT_REPOSITORY,
  RESERVATION_STORE,
  STOCK_LEDGER,
  WAREHOUSE_REPOSITORY,
} from './domain/repositories';
import { InventoryController } from './infrastructure/http/inventory.controller';
import { StockReservationsController } from './infrastructure/http/stock-reservations.controller';
import {
  PrismaInventoryDocumentRepository,
  PrismaReservationStore,
  PrismaStockLedger,
  PrismaWarehouseRepository,
} from './infrastructure/persistence/prisma-inventory';
import { PrismaInventoryReadModel } from './infrastructure/persistence/prisma-inventory-read-model';

/**
 * Inventario (doc 13): almacenes, documentos que mueven stock por un ledger inmutable con costo
 * promedio ponderado, ajustes aprobados con `approvals`, disponible online (`StockUpdated` al
 * outbox), la reserva síncrona que el e-commerce pide antes de cobrar y la asignación a almacén
 * de los pedidos pagados (`AllocateOrderStockCommand`, la usa `sales`).
 */
@Module({
  imports: [CqrsModule],
  controllers: [InventoryController, StockReservationsController],
  providers: [
    CreateInventoryDocumentHandler,
    InventoryApprovalReactor,
    CreateWarehouseHandler,
    UpdateWarehouseHandler,
    AddLocationHandler,
    ReserveStockHandler,
    ExpireReservationsHandler,
    AllocateOrderStockHandler,
    ReleaseOrderStockHandler,
    InventoryOrderEvents,
    { provide: WAREHOUSE_REPOSITORY, useClass: PrismaWarehouseRepository },
    { provide: INVENTORY_DOCUMENT_REPOSITORY, useClass: PrismaInventoryDocumentRepository },
    PrismaStockLedger,
    { provide: STOCK_LEDGER, useExisting: PrismaStockLedger },
    { provide: RESERVATION_STORE, useClass: PrismaReservationStore },
    { provide: INVENTORY_READ_MODEL, useClass: PrismaInventoryReadModel },
  ],
  // `sales` contabiliza la salida por venta con el mismo ledger, dentro de su transacción.
  exports: [InventoryOrderEvents, PrismaStockLedger],
})
export class InventoryModule {}

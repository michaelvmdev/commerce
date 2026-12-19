import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { InventoryModule } from '../inventory/inventory.module';
import {
  ChangePurchaseOrderStatusHandler,
  CreatePurchaseOrderHandler,
  GetGoodsReceiptHandler,
  GetPurchaseOrderHandler,
  ListGoodsReceiptsHandler,
  ListPurchaseOrdersHandler,
  PurchasingApprovalReactor,
  ReceiveGoodsHandler,
  SubmitPurchaseOrderHandler,
  UpdatePurchaseOrderHandler,
} from './application/order-commands';
import {
  GOODS_RECEIVING,
  PURCHASE_ORDER_REPOSITORY,
  PURCHASING_DIRECTORY,
  PURCHASING_QUERIES,
  SUPPLIER_REPOSITORY,
} from './application/ports';
import {
  AddSupplierBankAccountHandler,
  ChangeSupplierStatusHandler,
  CreateSupplierHandler,
  DeactivateSupplierBankAccountHandler,
  GetSupplierHandler,
  ListSuppliersHandler,
  UpdateSupplierHandler,
} from './application/supplier-commands';
import { PurchaseOrdersController } from './infrastructure/http/purchase-orders.controller';
import { SuppliersController } from './infrastructure/http/suppliers.controller';
import {
  PrismaGoodsReceiving,
  PrismaPurchaseOrderRepository,
  PrismaPurchasingDirectory,
  PrismaPurchasingQueries,
  PrismaSupplierRepository,
} from './infrastructure/persistence/prisma-purchasing';

/**
 * Compras (doc 14 §2, §4, §5): proveedores con cuentas bancarias verificadas por otra persona,
 * órdenes de compra con aprobación por monto (`approvals`) y recepciones contra la orden que entran
 * al stock con `purchase_receipt` (ledger de `inventory`). Facturas, cuentas por pagar y pagos
 * llegan con `payables`.
 */
@Module({
  imports: [CqrsModule, InventoryModule],
  controllers: [SuppliersController, PurchaseOrdersController],
  providers: [
    { provide: SUPPLIER_REPOSITORY, useClass: PrismaSupplierRepository },
    { provide: PURCHASE_ORDER_REPOSITORY, useClass: PrismaPurchaseOrderRepository },
    { provide: PURCHASING_DIRECTORY, useClass: PrismaPurchasingDirectory },
    { provide: GOODS_RECEIVING, useClass: PrismaGoodsReceiving },
    { provide: PURCHASING_QUERIES, useClass: PrismaPurchasingQueries },
    CreateSupplierHandler,
    UpdateSupplierHandler,
    ChangeSupplierStatusHandler,
    AddSupplierBankAccountHandler,
    DeactivateSupplierBankAccountHandler,
    ListSuppliersHandler,
    GetSupplierHandler,
    CreatePurchaseOrderHandler,
    UpdatePurchaseOrderHandler,
    SubmitPurchaseOrderHandler,
    ChangePurchaseOrderStatusHandler,
    ReceiveGoodsHandler,
    PurchasingApprovalReactor,
    ListPurchaseOrdersHandler,
    GetPurchaseOrderHandler,
    ListGoodsReceiptsHandler,
    GetGoodsReceiptHandler,
  ],
})
export class PurchasingModule {}

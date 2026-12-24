import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { CustomersModule } from '../customers/customers.module';

import {
  AdjustPointsHandler,
  CancelPointsCouponHandler,
  GetLoyaltyProgramHandler,
  GetMyLoyaltyHandler,
  GetPointsAccountHandler,
  GetPointsLiabilityHandler,
  ListPointsAccountsHandler,
  ListPointsTransactionsHandler,
  RedeemPointsHandler,
  RunLoyaltyMaintenanceHandler,
  UpdateLoyaltyProgramHandler,
} from './application/loyalty-commands';
import {
  LOYALTY_PROGRAM_REPOSITORY,
  LOYALTY_QUERIES,
  POINTS_CODES,
  POINTS_LEDGER,
} from './application/ports';
import {
  BackofficeLoyaltyController,
  CustomerLoyaltyController,
  LoyaltyMaintenanceController,
} from './infrastructure/http/loyalty.controllers';
import {
  CryptoPointsCodes,
  PrismaLoyaltyProgramRepository,
  PrismaLoyaltyQueries,
  PrismaPointsLedger,
} from './infrastructure/persistence/prisma-loyalty';

/**
 * Programa de puntos (doc 08 §4): libro inmutable por lotes con vencimiento FIFO, puntos al
 * cerrarse el pedido (pasado el plazo de devolución), reversión si después se devuelve dinero y
 * canje por cupones personales de `promotions` (descuento de pedido: baja la base del IGV y no
 * toca pagos ni el ERP).
 */
@Module({
  imports: [CqrsModule, CustomersModule],
  controllers: [CustomerLoyaltyController, BackofficeLoyaltyController, LoyaltyMaintenanceController],
  providers: [
    { provide: LOYALTY_PROGRAM_REPOSITORY, useClass: PrismaLoyaltyProgramRepository },
    { provide: POINTS_LEDGER, useClass: PrismaPointsLedger },
    { provide: POINTS_CODES, useClass: CryptoPointsCodes },
    { provide: LOYALTY_QUERIES, useClass: PrismaLoyaltyQueries },
    GetMyLoyaltyHandler,
    ListPointsTransactionsHandler,
    RedeemPointsHandler,
    CancelPointsCouponHandler,
    GetLoyaltyProgramHandler,
    UpdateLoyaltyProgramHandler,
    ListPointsAccountsHandler,
    GetPointsAccountHandler,
    AdjustPointsHandler,
    GetPointsLiabilityHandler,
    RunLoyaltyMaintenanceHandler,
  ],
})
export class LoyaltyModule {}

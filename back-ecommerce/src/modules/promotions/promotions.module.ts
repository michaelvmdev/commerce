import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  ChangePromotionHandler,
  CreateCouponCodeHandler,
  CreatePromotionHandler,
  GetPromotionHandler,
  ListPromotionsHandler,
  SetCouponCodeActiveHandler,
} from './application/commands';
import {
  COUPON_CODE_REPOSITORY,
  PROMOTION_APPROVAL_POLICIES,
  PROMOTION_QUERIES,
  PROMOTION_REPOSITORY,
  STORE_PROMOTION_QUERIES,
} from './application/ports';
import { PromotionApprovalEvents } from './application/promotion-approvals';
import { PromotionEvaluator } from './application/promotion-evaluator';
import { GetStorePromotionHandler, ListStorePromotionsHandler } from './application/store-promotions';
import { PromotionsBackofficeController } from './infrastructure/http/promotions.controller';
import { StorePromotionsController } from './infrastructure/http/store-promotions.controller';
import {
  PrismaPromotionApprovalPolicies,
  PrismaPromotionQueries,
  PrismaPromotionRepository,
} from './infrastructure/persistence/prisma-promotions';

/**
 * Promociones (doc 03): motor declarativo (producto y pedido, compra X lleva Y, escalonadas),
 * cupones con códigos, combinabilidad y prorrateo, y su ficha pública en la tienda (DL 1044).
 * Exporta el evaluador que usa el carrito y el consumidor de las decisiones de aprobación del ERP
 * (lo registra el módulo `integration`).
 */
@Module({
  imports: [CqrsModule],
  controllers: [PromotionsBackofficeController, StorePromotionsController],
  providers: [
    PrismaPromotionRepository,
    { provide: PROMOTION_REPOSITORY, useExisting: PrismaPromotionRepository },
    { provide: COUPON_CODE_REPOSITORY, useExisting: PrismaPromotionRepository },
    PrismaPromotionQueries,
    { provide: PROMOTION_QUERIES, useExisting: PrismaPromotionQueries },
    { provide: STORE_PROMOTION_QUERIES, useExisting: PrismaPromotionQueries },
    { provide: PROMOTION_APPROVAL_POLICIES, useClass: PrismaPromotionApprovalPolicies },
    PromotionApprovalEvents,
    PromotionEvaluator,
    CreatePromotionHandler,
    ChangePromotionHandler,
    CreateCouponCodeHandler,
    SetCouponCodeActiveHandler,
    ListPromotionsHandler,
    GetPromotionHandler,
    ListStorePromotionsHandler,
    GetStorePromotionHandler,
  ],
  exports: [PromotionEvaluator, PromotionApprovalEvents],
})
export class PromotionsModule {}

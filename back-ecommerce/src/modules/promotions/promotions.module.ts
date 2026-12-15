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
import { COUPON_CODE_REPOSITORY, PROMOTION_QUERIES, PROMOTION_REPOSITORY } from './application/ports';
import { PromotionEvaluator } from './application/promotion-evaluator';
import { PromotionsBackofficeController } from './infrastructure/http/promotions.controller';
import {
  PrismaPromotionQueries,
  PrismaPromotionRepository,
} from './infrastructure/persistence/prisma-promotions';

/**
 * Promociones (doc 03): motor declarativo (producto y pedido, compra X lleva Y, escalonadas),
 * cupones con códigos, combinabilidad y prorrateo. Exporta el evaluador que usa el carrito.
 */
@Module({
  imports: [CqrsModule],
  controllers: [PromotionsBackofficeController],
  providers: [
    PrismaPromotionRepository,
    { provide: PROMOTION_REPOSITORY, useExisting: PrismaPromotionRepository },
    { provide: COUPON_CODE_REPOSITORY, useExisting: PrismaPromotionRepository },
    { provide: PROMOTION_QUERIES, useClass: PrismaPromotionQueries },
    PromotionEvaluator,
    CreatePromotionHandler,
    ChangePromotionHandler,
    CreateCouponCodeHandler,
    SetCouponCodeActiveHandler,
    ListPromotionsHandler,
    GetPromotionHandler,
  ],
  exports: [PromotionEvaluator],
})
export class PromotionsModule {}

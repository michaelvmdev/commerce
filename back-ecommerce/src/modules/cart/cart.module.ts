import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { CustomersModule } from '../customers/customers.module';
import { PromotionEvaluator } from '../promotions/application/promotion-evaluator';
import { PromotionsModule } from '../promotions/promotions.module';
import { ShippingQuoter } from '../shipping/application/shipping-quoter';
import { ShippingModule } from '../shipping/shipping.module';
import { CartAccess } from './application/cart-access';
import {
  AddCartItemHandler,
  ChangeCartLineHandler,
  ClearCartHandler,
  GetCartHandler,
  MergeGuestCartHandler,
  PurgeGuestCartsHandler,
} from './application/commands';
import { ApplyCartCouponHandler, RemoveCartCouponHandler } from './application/coupons';
import { CART_CATALOG, CART_PROMOTIONS, CART_SHIPPING, CART_TOKENS, TAX_RATES } from './application/ports';
import { ChooseCartShippingHandler, ClearCartShippingHandler } from './application/shipping';
import { CART_REPOSITORY } from './domain/repositories';
import { CartMaintenanceController, StoreCartController } from './infrastructure/http/cart.controllers';
import {
  CryptoCartTokens,
  PrismaCartCatalog,
  PrismaCartRepository,
  PrismaTaxRates,
} from './infrastructure/persistence/prisma-cart';

/**
 * Carrito (doc 02): invitado (token) y cliente, fusión al iniciar sesión, guardar para después,
 * recálculo con precios vigentes, promociones y cupones (módulo `promotions`), envío cotizado al
 * destino elegido (módulo `shipping`) e IGV, y purga de carritos de invitados vencidos.
 */
@Module({
  imports: [CqrsModule, CustomersModule, PromotionsModule, ShippingModule],
  controllers: [StoreCartController, CartMaintenanceController],
  providers: [
    { provide: CART_REPOSITORY, useClass: PrismaCartRepository },
    { provide: CART_CATALOG, useClass: PrismaCartCatalog },
    { provide: TAX_RATES, useClass: PrismaTaxRates },
    { provide: CART_TOKENS, useClass: CryptoCartTokens },
    { provide: CART_PROMOTIONS, useExisting: PromotionEvaluator },
    { provide: CART_SHIPPING, useExisting: ShippingQuoter },
    CartAccess,
    GetCartHandler,
    AddCartItemHandler,
    ChangeCartLineHandler,
    ClearCartHandler,
    MergeGuestCartHandler,
    PurgeGuestCartsHandler,
    ApplyCartCouponHandler,
    RemoveCartCouponHandler,
    ChooseCartShippingHandler,
    ClearCartShippingHandler,
  ],
  // El checkout (módulo `orders`) recalcula el carrito igual que la tienda.
  exports: [CartAccess, CART_TOKENS],
})
export class CartModule {}

import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { CustomersModule } from '../customers/customers.module';
import { CartAccess } from './application/cart-access';
import {
  AddCartItemHandler,
  ChangeCartLineHandler,
  ClearCartHandler,
  GetCartHandler,
  MergeGuestCartHandler,
  PurgeGuestCartsHandler,
} from './application/commands';
import { CART_CATALOG, CART_TOKENS, TAX_RATES } from './application/ports';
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
 * recálculo con precios vigentes e IGV, y purga de carritos de invitados vencidos.
 */
@Module({
  imports: [CqrsModule, CustomersModule],
  controllers: [StoreCartController, CartMaintenanceController],
  providers: [
    { provide: CART_REPOSITORY, useClass: PrismaCartRepository },
    { provide: CART_CATALOG, useClass: PrismaCartCatalog },
    { provide: TAX_RATES, useClass: PrismaTaxRates },
    { provide: CART_TOKENS, useClass: CryptoCartTokens },
    CartAccess,
    GetCartHandler,
    AddCartItemHandler,
    ChangeCartLineHandler,
    ClearCartHandler,
    MergeGuestCartHandler,
    PurgeGuestCartsHandler,
  ],
})
export class CartModule {}

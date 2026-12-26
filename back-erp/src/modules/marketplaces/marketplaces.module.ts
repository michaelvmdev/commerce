import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import {
  CreateListingHandler,
  CreateMarketplaceAccountHandler,
  UpdateListingHandler,
  UpdateMarketplaceAccountHandler,
} from './application/account-commands';
import {
  LISTING_REPOSITORY,
  MARKETPLACE_ACCOUNT_REPOSITORY,
  MARKETPLACE_GATEWAYS,
  MARKETPLACE_ORDER_REPOSITORY,
  MARKETPLACE_REFERENCE_DATA,
  MARKETPLACES_READ_MODEL,
} from './application/ports';
import {
  CancelMarketplaceOrderHandler,
  MarketplaceOrderProcessor,
  RegisterMarketplaceOrderHandler,
  RetryMarketplaceOrderHandler,
  RunMarketplaceSyncHandler,
} from './application/sync-commands';
import {
  FakeMarketplaceGateway,
  StaticMarketplaceGateways,
} from './infrastructure/gateways/fake-marketplace-gateway';
import {
  MarketplacesController,
  MarketplacesCronController,
} from './infrastructure/http/marketplaces.controller';
import {
  PrismaListings,
  PrismaMarketplaceAccounts,
  PrismaMarketplaceOrders,
  PrismaMarketplaceReferenceData,
} from './infrastructure/persistence/prisma-marketplaces';
import { PrismaMarketplacesReadModel } from './infrastructure/persistence/prisma-marketplaces-read-model';

/**
 * Marketplaces (doc 18): cuentas de vendedor, publicaciones con el stock en línea menos un colchón
 * y el precio de la lista de la cuenta, y pedidos importados (o registrados a mano) que pasan a
 * pedido de venta `MKT-`, comprobante (`billing`) y cuenta por cobrar al marketplace
 * (`receivables`). Cada marketplace es un adaptador detrás de `MarketplaceGateway`; hoy solo el
 * falso.
 */
@Module({
  imports: [CqrsModule],
  controllers: [MarketplacesController, MarketplacesCronController],
  providers: [
    FakeMarketplaceGateway,
    { provide: MARKETPLACE_GATEWAYS, useClass: StaticMarketplaceGateways },
    { provide: MARKETPLACE_ACCOUNT_REPOSITORY, useClass: PrismaMarketplaceAccounts },
    { provide: LISTING_REPOSITORY, useClass: PrismaListings },
    { provide: MARKETPLACE_ORDER_REPOSITORY, useClass: PrismaMarketplaceOrders },
    { provide: MARKETPLACE_REFERENCE_DATA, useClass: PrismaMarketplaceReferenceData },
    { provide: MARKETPLACES_READ_MODEL, useClass: PrismaMarketplacesReadModel },
    MarketplaceOrderProcessor,
    CreateMarketplaceAccountHandler,
    UpdateMarketplaceAccountHandler,
    CreateListingHandler,
    UpdateListingHandler,
    RegisterMarketplaceOrderHandler,
    RetryMarketplaceOrderHandler,
    CancelMarketplaceOrderHandler,
    RunMarketplaceSyncHandler,
  ],
})
export class MarketplacesModule {}

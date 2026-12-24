import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import { FEED_CATALOG, FEED_CONTEXT, GetProductFeedHandler } from './application/feed-queries';
import { type FeedContext } from './domain/feed';
import { StoreFeedsController } from './infrastructure/feeds.controller';
import { PrismaFeedCatalog } from './infrastructure/prisma-feed-catalog';

/**
 * Feeds de productos para publicidad (doc 17 §3.14): el catálogo publicado para Google Merchant
 * Center (RSS) y el catálogo de Meta (CSV), calculados al pedirlos y con caché en la CDN.
 */
@Module({
  imports: [CqrsModule],
  controllers: [StoreFeedsController],
  providers: [
    GetProductFeedHandler,
    { provide: FEED_CATALOG, useClass: PrismaFeedCatalog },
    {
      provide: FEED_CONTEXT,
      inject: [AppConfig],
      // Las imágenes del disco local se sirven en /api/v1/files: el BFF de la tienda las publica.
      useFactory: (config: AppConfig): FeedContext => ({
        storefrontUrl: config.customerAuth.storefrontUrl,
        assetBaseUrl: config.customerAuth.storefrontUrl,
      }),
    },
  ],
})
export class FeedsModule {}

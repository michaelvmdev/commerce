import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import { CustomersModule } from '../customers/customers.module';
import {
  PURCHASE_LEDGER,
  RATING_SETTINGS_STORE,
  REVIEW_QUERIES,
  REVIEW_REPOSITORY,
  REVIEW_REQUEST_STORE,
} from './application/ports';
import {
  DeleteReviewHandler,
  EditReviewHandler,
  GetBackofficeReviewHandler,
  GetProductReviewsHandler,
  GetRatingSettingsHandler,
  ListBackofficeReviewsHandler,
  ListMyReviewsHandler,
  ListReviewableProductsHandler,
  ModerateReviewHandler,
  RecomputeRatingsHandler,
  RemoveRatingSettingsHandler,
  ReportReviewHandler,
  RespondReviewHandler,
  SetRatingSettingsHandler,
  VoteReviewHandler,
  WriteReviewHandler,
} from './application/review-commands';
import {
  REVIEW_REQUEST_SETTINGS,
  type ReviewRequestSettings,
  SendReviewRequestsHandler,
} from './application/review-requests';
import {
  BackofficeReviewsController,
  CustomerReviewsController,
  ReviewMaintenanceController,
  StoreReviewsController,
} from './infrastructure/http/reviews.controllers';
import {
  PrismaPurchaseLedger,
  PrismaRatingSettingsStore,
  PrismaReviewQueries,
  PrismaReviewRepository,
  PrismaReviewRequestStore,
} from './infrastructure/persistence/prisma-reviews';

/**
 * Reseñas de producto (doc 07 §1): solo compradores verificados (línea entregada), moderación con
 * filtros automáticos que marcan, respuesta pública de la tienda, votos de utilidad, reportes,
 * valoración desnormalizada con promedio bayesiano y el correo que pide reseñar tras la entrega.
 */
@Module({
  imports: [CqrsModule, CustomersModule],
  controllers: [
    StoreReviewsController,
    CustomerReviewsController,
    BackofficeReviewsController,
    ReviewMaintenanceController,
  ],
  providers: [
    { provide: REVIEW_REPOSITORY, useClass: PrismaReviewRepository },
    { provide: PURCHASE_LEDGER, useClass: PrismaPurchaseLedger },
    { provide: REVIEW_QUERIES, useClass: PrismaReviewQueries },
    { provide: RATING_SETTINGS_STORE, useClass: PrismaRatingSettingsStore },
    { provide: REVIEW_REQUEST_STORE, useClass: PrismaReviewRequestStore },
    {
      provide: REVIEW_REQUEST_SETTINGS,
      inject: [AppConfig],
      useFactory: (config: AppConfig): ReviewRequestSettings => ({
        storefrontUrl: config.customerAuth.storefrontUrl,
      }),
    },
    ListMyReviewsHandler,
    ListReviewableProductsHandler,
    WriteReviewHandler,
    EditReviewHandler,
    DeleteReviewHandler,
    GetProductReviewsHandler,
    VoteReviewHandler,
    ReportReviewHandler,
    ListBackofficeReviewsHandler,
    GetBackofficeReviewHandler,
    ModerateReviewHandler,
    RespondReviewHandler,
    GetRatingSettingsHandler,
    SetRatingSettingsHandler,
    RemoveRatingSettingsHandler,
    RecomputeRatingsHandler,
    SendReviewRequestsHandler,
  ],
})
export class ReviewsModule {}

import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from './config/app-config';
import { BackofficeModule } from './modules/backoffice/backoffice.module';
import { CartModule } from './modules/cart/cart.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { ContentModule } from './modules/content/content.module';
import { CustomersModule } from './modules/customers/customers.module';
import { FilesModule } from './modules/files/files.module';
import { HealthModule } from './modules/health/health.module';
import { IntegrationModule } from './modules/integration/integration.module';
import { PromotionsModule } from './modules/promotions/promotions.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { ComplaintsModule } from './modules/complaints/complaints.module';
import { ReturnsModule } from './modules/returns/returns.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { SupportModule } from './modules/support/support.module';
import { LoyaltyModule } from './modules/loyalty/loyalty.module';
import { SegmentsModule } from './modules/segments/segments.module';
import { MarketingModule } from './modules/marketing/marketing.module';
import { FeedsModule } from './modules/feeds/feeds.module';
import { RetentionModule } from './modules/retention/retention.module';
import { AlertsModule } from './modules/alerts/alerts.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ShippingModule } from './modules/shipping/shipping.module';
import { loggerParams } from './shared/infrastructure/http/logger.config';
import { RateLimitModule } from './shared/infrastructure/rate-limit/rate-limit.module';
import { SharedModule } from './shared/shared.module';

@Module({
  imports: [
    SharedModule,
    RateLimitModule,
    NotificationsModule,
    LoggerModule.forRootAsync({ inject: [AppConfig], useFactory: loggerParams }),
    HealthModule,
    FilesModule,
    BackofficeModule,
    CatalogModule,
    ContentModule,
    CustomersModule,
    PromotionsModule,
    ShippingModule,
    OrdersModule,
    PaymentsModule,
    ComplaintsModule,
    ReturnsModule,
    ReviewsModule,
    FeedbackModule,
    SupportModule,
    LoyaltyModule,
    SegmentsModule,
    MarketingModule,
    FeedsModule,
    CartModule,
    IntegrationModule,
    RetentionModule,
    AlertsModule,
  ],
})
export class AppModule {}

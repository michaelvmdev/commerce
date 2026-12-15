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
import { loggerParams } from './shared/infrastructure/http/logger.config';
import { SharedModule } from './shared/shared.module';

@Module({
  imports: [
    SharedModule,
    LoggerModule.forRootAsync({ inject: [AppConfig], useFactory: loggerParams }),
    HealthModule,
    FilesModule,
    BackofficeModule,
    CatalogModule,
    ContentModule,
    CustomersModule,
    PromotionsModule,
    CartModule,
    IntegrationModule,
  ],
})
export class AppModule {}

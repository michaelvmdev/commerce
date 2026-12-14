import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from './config/app-config';
import { FilesModule } from './modules/files/files.module';
import { HealthModule } from './modules/health/health.module';
import { IamModule } from './modules/iam/iam.module';
import { ImportsModule } from './modules/imports/imports.module';
import { SettingsModule } from './modules/settings/settings.module';
import { IntegrationModule } from './modules/integration/integration.module';
import { ProductsModule } from './modules/products/products.module';
import { loggerParams } from './shared/infrastructure/http/logger.config';
import { SharedModule } from './shared/shared.module';

@Module({
  imports: [
    SharedModule,
    LoggerModule.forRootAsync({ inject: [AppConfig], useFactory: loggerParams }),
    HealthModule,
    IamModule,
    SettingsModule,
    ProductsModule,
    ImportsModule,
    IntegrationModule,
    FilesModule,
  ],
})
export class AppModule {}

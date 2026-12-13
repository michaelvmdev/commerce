import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from './config/app-config';
import { BackofficeModule } from './modules/backoffice/backoffice.module';
import { FilesModule } from './modules/files/files.module';
import { HealthModule } from './modules/health/health.module';
import { loggerParams } from './shared/infrastructure/http/logger.config';
import { SharedModule } from './shared/shared.module';

@Module({
  imports: [
    SharedModule,
    LoggerModule.forRootAsync({ inject: [AppConfig], useFactory: loggerParams }),
    HealthModule,
    FilesModule,
    BackofficeModule,
  ],
})
export class AppModule {}

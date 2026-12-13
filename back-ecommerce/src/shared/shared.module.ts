import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { SystemClock, UuidV7Generator } from '@commerce/kernel';
import { AppConfig, validateEnv, type Env } from '../config/app-config';
import { CLOCK, ID_GENERATOR } from './application/tokens';
import { PrismaService } from './infrastructure/prisma/prisma.service';

/** Infraestructura compartida por todos los módulos: configuración, reloj, ids y Prisma. */
@Global()
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv })],
  providers: [
    {
      provide: AppConfig,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new AppConfig({
          NODE_ENV: config.get('NODE_ENV', { infer: true }),
          PORT: config.get('PORT', { infer: true }),
          DATABASE_URL: config.get('DATABASE_URL', { infer: true }),
          CORS_ORIGINS: config.get('CORS_ORIGINS', { infer: true }),
          LOG_LEVEL: config.get('LOG_LEVEL', { infer: true }),
          SWAGGER_ENABLED: config.get('SWAGGER_ENABLED', { infer: true }),
          FILE_STORAGE_DRIVER: config.get('FILE_STORAGE_DRIVER', { infer: true }),
          FILE_STORAGE_LOCAL_DIR: config.get('FILE_STORAGE_LOCAL_DIR', { infer: true }),
        }),
    },
    { provide: CLOCK, useClass: SystemClock },
    {
      provide: ID_GENERATOR,
      inject: [CLOCK],
      useFactory: (clock: SystemClock) => new UuidV7Generator(clock),
    },
    PrismaService,
  ],
  exports: [AppConfig, CLOCK, ID_GENERATOR, PrismaService],
})
export class SharedModule {}

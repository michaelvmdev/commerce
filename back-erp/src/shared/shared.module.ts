import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { SystemClock, UuidV7Generator } from '@commerce/kernel';
import { AppConfig, envSchema, validateEnv, type Env } from '../config/app-config';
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
      // ConfigModule ya validó y transformó el entorno (validateEnv); aquí solo se tipa.
      useFactory: (config: ConfigService<Env, true>) =>
        new AppConfig(
          Object.fromEntries(
            Object.keys(envSchema.shape).map((key) => [key, config.get(key as keyof Env, { infer: true })]),
          ) as Env,
        ),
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

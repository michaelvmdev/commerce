import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { SystemClock, UuidV7Generator, type Clock } from '@commerce/kernel';
import { AppConfig, envSchema, validateEnv, type Env } from '../config/app-config';
import { ACCESS_TOKEN_VERIFIER } from './application/auth';
import { EMAIL_SENDER, type EmailSender } from './application/email';
import { HOLIDAY_CALENDAR, UBIGEO_DIRECTORY } from './application/geography';
import { IDEMPOTENCY_STORE } from './application/idempotency';
import { STORE_POLICIES } from './application/store-policies';
import { CLOCK, ID_GENERATOR } from './application/tokens';
import { RemoteJwksStaffTokenVerifier } from './infrastructure/auth/remote-jwks-staff-token.verifier';
import { StaffAuthGuard } from './infrastructure/auth/staff-auth';
import { LogEmailSender, MailpitEmailSender, ResendEmailSender } from './infrastructure/email/email-senders';
import { IdempotentRequests } from './infrastructure/idempotency/idempotent-requests';
import { PrismaIdempotencyStore } from './infrastructure/idempotency/prisma-idempotency.store';
import { PrismaHolidayCalendar, PrismaUbigeoDirectory } from './infrastructure/prisma/prisma-geography';
import { PrismaService } from './infrastructure/prisma/prisma.service';
import { PrismaStorePolicies } from './infrastructure/prisma/prisma-store-policies';

/**
 * Infraestructura compartida por todos los módulos: configuración, reloj, ids, Prisma, correo,
 * idempotencia de la API y datos de referencia de Perú (Ubigeos y feriados).
 */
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
    // Datos de referencia de Perú: Ubigeos del INEI y feriados nacionales.
    { provide: UBIGEO_DIRECTORY, useClass: PrismaUbigeoDirectory },
    { provide: HOLIDAY_CALENDAR, useClass: PrismaHolidayCalendar },
    // Políticas que vienen del ERP (plazo de devolución y de pago).
    { provide: STORE_POLICIES, useClass: PrismaStorePolicies },
    // Idempotency-Key de la API (checkout y pagos).
    { provide: IDEMPOTENCY_STORE, useClass: PrismaIdempotencyStore },
    IdempotentRequests,
    // Personal del backoffice: JWT del iam de back-erp, verificados con su JWKS público.
    {
      provide: ACCESS_TOKEN_VERIFIER,
      inject: [AppConfig, CLOCK],
      useFactory: (config: AppConfig, clock: Clock) =>
        RemoteJwksStaffTokenVerifier.fromUrl(
          config.staffAuth.jwksUrl,
          { issuer: config.staffAuth.issuer, audience: 'ecommerce' },
          clock,
        ),
    },
    // Correo transaccional: Mailpit (local), Resend (Vercel) o solo log.
    {
      provide: EMAIL_SENDER,
      inject: [AppConfig],
      useFactory: ({ email }: AppConfig): EmailSender => {
        switch (email.transport) {
          case 'mailpit':
            return new MailpitEmailSender(email.mailpitUrl, email.from);
          case 'resend':
            return new ResendEmailSender(email.resendApiKey, email.from);
          case 'log':
            return new LogEmailSender();
        }
      },
    },
    // Todo endpoint exige JWT del personal salvo @Public() (tienda pública, health, webhooks).
    { provide: APP_GUARD, useClass: StaffAuthGuard },
  ],
  exports: [
    AppConfig,
    CLOCK,
    ID_GENERATOR,
    PrismaService,
    ACCESS_TOKEN_VERIFIER,
    EMAIL_SENDER,
    UBIGEO_DIRECTORY,
    HOLIDAY_CALENDAR,
    STORE_POLICIES,
    IDEMPOTENCY_STORE,
    IdempotentRequests,
  ],
})
export class SharedModule {}

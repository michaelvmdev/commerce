import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { SystemClock, UuidV7Generator } from '@commerce/kernel';
import { AppConfig, envSchema, validateEnv, type Env } from '../config/app-config';
import { EMAIL_SENDER, type EmailSender } from './application/email';
import { CLOCK, ID_GENERATOR } from './application/tokens';
import { LogEmailSender, MailpitEmailSender, ResendEmailSender } from './infrastructure/email/email-senders';
import { PrismaService } from './infrastructure/prisma/prisma.service';

/** Infraestructura compartida por todos los módulos: configuración, reloj, ids, Prisma y correo. */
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
    // Correo al personal: Mailpit (local), Resend (Vercel) o solo log.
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
  ],
  exports: [AppConfig, CLOCK, ID_GENERATOR, PrismaService, EMAIL_SENDER],
})
export class SharedModule {}

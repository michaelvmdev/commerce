import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AppConfig } from '../../config/app-config';
import { CustomersModule } from '../customers/customers.module';
import {
  INBOUND_EMAIL_LOG,
  INBOUND_EMAIL_READER,
  SUPPORT_DIRECTORY,
  SUPPORT_LINKS,
  SUPPORT_POLICIES,
  SUPPORT_QUERIES,
  SUPPORT_SETTINGS,
  type SupportSettings,
  TICKET_REPOSITORY,
} from './application/ports';
import {
  AutoCloseTicketsHandler,
  CustomerReplyHandler,
  CustomerTicketHandler,
  CustomerTicketsHandler,
  GetTicketHandler,
  ListTicketsHandler,
  OpenTicketHandler,
  ReceiveSupportEmailHandler,
  RegisterTicketHandler,
  StaffTicketActionHandler,
  SupportMetricsHandler,
} from './application/support-commands';
import { SupportMailer } from './application/support-mailer';
import {
  BackofficeSupportController,
  CustomerSupportController,
  StoreSupportController,
  SupportMaintenanceController,
} from './infrastructure/http/support.controllers';
import {
  PrismaInboundEmailLog,
  PrismaSupportDirectory,
  PrismaSupportPolicies,
  PrismaSupportQueries,
  PrismaTicketRepository,
} from './infrastructure/persistence/prisma-support';
import { HmacSupportLinks, ResendInboundEmailReader } from './infrastructure/support-adapters';

/**
 * Atención al cliente (doc 21): tickets por web y correo (respuestas por `Reply-To` y el webhook
 * `email.received` de Resend), WhatsApp y teléfono registrados por el personal, conversación
 * inmutable con notas internas y SLA por prioridad en horas hábiles de Lima.
 */
@Module({
  imports: [CqrsModule, CustomersModule],
  controllers: [
    StoreSupportController,
    CustomerSupportController,
    BackofficeSupportController,
    SupportMaintenanceController,
  ],
  providers: [
    { provide: TICKET_REPOSITORY, useClass: PrismaTicketRepository },
    { provide: INBOUND_EMAIL_LOG, useClass: PrismaInboundEmailLog },
    { provide: INBOUND_EMAIL_READER, useClass: ResendInboundEmailReader },
    { provide: SUPPORT_DIRECTORY, useClass: PrismaSupportDirectory },
    { provide: SUPPORT_POLICIES, useClass: PrismaSupportPolicies },
    { provide: SUPPORT_LINKS, useClass: HmacSupportLinks },
    { provide: SUPPORT_QUERIES, useClass: PrismaSupportQueries },
    {
      provide: SUPPORT_SETTINGS,
      inject: [AppConfig],
      useFactory: (config: AppConfig): SupportSettings => ({
        storefrontUrl: config.customerAuth.storefrontUrl,
        inboundAddress: config.supportInboundAddress,
        ownAddresses: [config.email.from],
      }),
    },
    SupportMailer,
    OpenTicketHandler,
    RegisterTicketHandler,
    CustomerReplyHandler,
    StaffTicketActionHandler,
    AutoCloseTicketsHandler,
    ReceiveSupportEmailHandler,
    ListTicketsHandler,
    GetTicketHandler,
    CustomerTicketsHandler,
    CustomerTicketHandler,
    SupportMetricsHandler,
  ],
})
export class SupportModule {}

import { Global, Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { NOTIFIER } from '../../shared/application/notifications';
import {
  ActivateTemplateVersionHandler,
  AddSuppressionHandler,
  ApplyEmailProviderEventHandler,
  CreateTemplateVersionHandler,
  GetNotificationLogHandler,
  GetNotificationTemplateHandler,
  ListNotificationLogHandler,
  ListNotificationTemplatesHandler,
  ListSuppressionsHandler,
  PreviewTemplateHandler,
  RemoveSuppressionHandler,
  ResendNotificationHandler,
  RetryNotificationsHandler,
  SetTemplateEnabledHandler,
} from './application/notification-commands';
import { NotificationDispatcher } from './application/notification-dispatcher';
import {
  NOTIFICATION_LOG_STORE,
  NOTIFICATION_TEMPLATE_REPOSITORY,
  SUPPRESSION_LIST,
} from './application/ports';
import {
  NotificationMaintenanceController,
  NotificationsBackofficeController,
  ResendWebhookController,
} from './infrastructure/http/notifications.controllers';
import {
  PrismaNotificationLogStore,
  PrismaNotificationTemplateRepository,
  PrismaSuppressionList,
} from './infrastructure/persistence/prisma-notifications';

/**
 * Comunicaciones transaccionales (doc 09): plantillas versionadas con su versión de fábrica,
 * registro idempotente de cada envío, reintentos con backoff (Vercel Cron), lista de supresión
 * alimentada por el webhook de Resend y backoffice. **Global**: los demás módulos envían por el
 * puerto `NOTIFIER` (`src/shared/application/notifications.ts`), nunca por `EMAIL_SENDER`.
 */
@Global()
@Module({
  imports: [CqrsModule],
  controllers: [
    NotificationsBackofficeController,
    ResendWebhookController,
    NotificationMaintenanceController,
  ],
  providers: [
    { provide: NOTIFICATION_TEMPLATE_REPOSITORY, useClass: PrismaNotificationTemplateRepository },
    { provide: NOTIFICATION_LOG_STORE, useClass: PrismaNotificationLogStore },
    { provide: SUPPRESSION_LIST, useClass: PrismaSuppressionList },
    NotificationDispatcher,
    { provide: NOTIFIER, useExisting: NotificationDispatcher },
    ListNotificationTemplatesHandler,
    GetNotificationTemplateHandler,
    CreateTemplateVersionHandler,
    ActivateTemplateVersionHandler,
    SetTemplateEnabledHandler,
    PreviewTemplateHandler,
    ListNotificationLogHandler,
    GetNotificationLogHandler,
    ResendNotificationHandler,
    RetryNotificationsHandler,
    ApplyEmailProviderEventHandler,
    ListSuppressionsHandler,
    AddSuppressionHandler,
    RemoveSuppressionHandler,
  ],
  exports: [NOTIFIER],
})
export class NotificationsModule {}

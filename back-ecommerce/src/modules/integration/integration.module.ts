import { Logger, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { waitUntil } from '@vercel/functions';
import { type Clock } from '@commerce/kernel';
import { AppConfig } from '../../config/app-config';
import { CLOCK } from '../../shared/application/tokens';
import { CatalogModule } from '../catalog/catalog.module';
import { SyncCatalogFromErp } from '../catalog/application/sync-catalog-from-erp';
import { OrderDocumentEvents } from '../orders/application/order-documents';
import { OrderShipmentEvents } from '../orders/application/order-shipments';
import { OrdersModule } from '../orders/orders.module';
import { PromotionsModule } from '../promotions/promotions.module';
import { PromotionApprovalEvents } from '../promotions/application/promotion-approvals';
import { ReturnInspectedEvents } from '../returns/application/return-commands';
import { ReturnsModule } from '../returns/returns.module';
import { SettingsSyncEvents } from '../settings/application/settings-sync';
import { SettingsModule } from '../settings/settings.module';
import {
  BACKGROUND_TASKS,
  type BackgroundTasks,
  EVENT_DELIVERY,
  type EventDelivery,
  OUTBOX_STORE,
  OutboxRelay,
  type OutboxStore,
  RelayTrigger,
} from './application/outbox-relay';
import { ReceiveErpEvent } from './application/receive-erp-event';
import { ErpEventsController } from './infrastructure/http/erp-events.controller';
import {
  OUTBOX_RELAY,
  OutboxRelayController,
  RELAY_TRIGGER,
  RelayAfterWriteInterceptor,
} from './infrastructure/http/outbox-relay.controller';
import { SignedHttpEventDelivery } from './infrastructure/http/signed-http-event-delivery';
import { PrismaOutboxStore } from './infrastructure/persistence/prisma-outbox.store';

/** En Vercel mantiene viva la función hasta terminar; fuera de Vercel la promesa corre sola. */
const vercelBackgroundTasks: BackgroundTasks = { run: (task) => void waitUntil(task) };

/**
 * Integración con back-erp (ADR 0003). Entrante: verifica la firma y reparte cada evento al
 * módulo que lo consume (al agregar un consumidor —stock, configuración…—, sumarlo aquí).
 * Saliente: relay del outbox por HTTP firmado, tras cada escritura y por Vercel Cron.
 */
@Module({
  imports: [CatalogModule, PromotionsModule, OrdersModule, ReturnsModule, SettingsModule],
  controllers: [ErpEventsController, OutboxRelayController],
  providers: [
    {
      provide: ReceiveErpEvent,
      inject: [
        SyncCatalogFromErp,
        PromotionApprovalEvents,
        OrderDocumentEvents,
        OrderShipmentEvents,
        ReturnInspectedEvents,
        SettingsSyncEvents,
      ],
      useFactory: (
        catalog: SyncCatalogFromErp,
        approvals: PromotionApprovalEvents,
        documents: OrderDocumentEvents,
        shipments: OrderShipmentEvents,
        returns: ReturnInspectedEvents,
        settings: SettingsSyncEvents,
      ) => new ReceiveErpEvent([catalog, approvals, documents, shipments, returns, settings]),
    },
    { provide: OUTBOX_STORE, useClass: PrismaOutboxStore },
    { provide: BACKGROUND_TASKS, useValue: vercelBackgroundTasks },
    {
      provide: EVENT_DELIVERY,
      inject: [AppConfig, CLOCK],
      useFactory: (config: AppConfig, clock: Clock): EventDelivery | null => {
        const delivery = config.outboxRelay.delivery;
        return delivery === null ? null : new SignedHttpEventDelivery(delivery.url, delivery.secret, clock);
      },
    },
    {
      provide: OUTBOX_RELAY,
      inject: [OUTBOX_STORE, EVENT_DELIVERY, CLOCK],
      useFactory: (store: OutboxStore, delivery: EventDelivery | null, clock: Clock) =>
        delivery === null ? null : new OutboxRelay(store, delivery, clock, 'ecommerce'),
    },
    {
      provide: RELAY_TRIGGER,
      inject: [AppConfig, OUTBOX_RELAY, BACKGROUND_TASKS],
      useFactory: (config: AppConfig, relay: OutboxRelay | null, background: BackgroundTasks) => {
        if (relay === null || !config.outboxRelay.afterRequest) return null;
        const logger = new Logger('OutboxRelay');
        return new RelayTrigger(relay, background, (error) => logger.error(error));
      },
    },
    { provide: APP_INTERCEPTOR, useClass: RelayAfterWriteInterceptor },
  ],
})
export class IntegrationModule {}

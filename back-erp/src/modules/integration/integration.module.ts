import { Logger, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { waitUntil } from '@vercel/functions';
import { type Clock } from '@commerce/kernel';
import { AppConfig } from '../../config/app-config';
import { CLOCK } from '../../shared/application/tokens';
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
import {
  OUTBOX_RELAY,
  OutboxRelayController,
  RELAY_TRIGGER,
  RelayAfterWriteInterceptor,
} from './infrastructure/http/outbox-relay.controller';
import { SignedHttpEventDelivery } from './infrastructure/http/signed-http-event-delivery';
import { PrismaOutboxStore } from './infrastructure/persistence/prisma-outbox.store';
import { ApprovalsModule } from '../approvals/approvals.module';
import { BillingModule } from '../billing/billing.module';
import { BillingOrderEvents } from '../billing/application/billing-commands';
import { EcommerceApprovalEvents } from '../approvals/application/ecommerce-approval-events';
import { InventoryModule } from '../inventory/inventory.module';
import { InventoryOrderEvents } from '../inventory/application/reservation-commands';
import { SalesModule } from '../sales/sales.module';
import { CustomerPrivacyEvents } from '../sales/application/customer-privacy';
import { SalesOrderEvents } from '../sales/application/sales-commands';
import { ReceivableEvents } from '../receivables/application/receivables-commands';
import { ReceivablesModule } from '../receivables/receivables.module';
import { ReturnRequestedEvents } from '../returns/application/return-commands';
import { ReturnsModule } from '../returns/returns.module';
import { ComplaintEvents } from '../complaints/application/complaint-commands';
import { ComplaintsModule } from '../complaints/complaints.module';
import { AlertsModule } from '../alerts/alerts.module';
import { StaffAlertReportEvents } from '../alerts/application/staff-alerts';
import { ReceiveEcommerceEvent } from './application/receive-ecommerce-event';
import { EcommerceEventsController } from './infrastructure/http/ecommerce-events.controller';

/** En Vercel mantiene viva la función hasta terminar; fuera de Vercel la promesa corre sola. */
const vercelBackgroundTasks: BackgroundTasks = { run: (task) => void waitUntil(task) };

/**
 * Integración con back-ecommerce (ADR 0003). Saliente: relay del outbox por HTTP firmado,
 * disparado tras cada escritura y por Vercel Cron como barrido de seguridad. Entrante: verifica
 * la firma y reparte cada evento al módulo que lo consume (al sumar un consumidor, agregarlo aquí).
 */
@Module({
  imports: [
    ApprovalsModule,
    InventoryModule,
    SalesModule,
    BillingModule,
    ReturnsModule,
    ReceivablesModule,
    ComplaintsModule,
    AlertsModule,
  ],
  controllers: [OutboxRelayController, EcommerceEventsController],
  providers: [
    {
      provide: ReceiveEcommerceEvent,
      inject: [
        EcommerceApprovalEvents,
        SalesOrderEvents,
        InventoryOrderEvents,
        BillingOrderEvents,
        ReturnRequestedEvents,
        ReceivableEvents,
        ComplaintEvents,
        CustomerPrivacyEvents,
        StaffAlertReportEvents,
      ],
      // Orden de reparto: ventas antes que inventario (la cancelación de algo despachado se
      // rechaza sin liberar stock; el pago crea el pedido y asigna almacén, y luego inventario
      // confirma lo que quedó como reserva de red) y facturación al final (necesita el pedido de
      // venta; si falla, lo anterior ya quedó hecho y el reintento lo ve como repetido). Cobros
      // (cuenta por cobrar a Culqi) usa el pedido de venta para enlazar el cargo. Reclamos y la
      // anonimización de clientes (`CustomerAnonymized`) y la foto de avisos de la tienda
      // (`StaffAlertsReported`) no comparten eventos con los demás.
      useFactory: (
        approvals: EcommerceApprovalEvents,
        sales: SalesOrderEvents,
        inventory: InventoryOrderEvents,
        billing: BillingOrderEvents,
        returns: ReturnRequestedEvents,
        receivables: ReceivableEvents,
        complaints: ComplaintEvents,
        privacy: CustomerPrivacyEvents,
        alerts: StaffAlertReportEvents,
      ) =>
        new ReceiveEcommerceEvent([
          approvals,
          sales,
          inventory,
          billing,
          returns,
          receivables,
          complaints,
          privacy,
          alerts,
        ]),
    },
    { provide: OUTBOX_STORE, useClass: PrismaOutboxStore },
    { provide: BACKGROUND_TASKS, useValue: vercelBackgroundTasks },
    {
      provide: EVENT_DELIVERY,
      inject: [AppConfig, CLOCK],
      useFactory: (config: AppConfig, clock: Clock): EventDelivery | null => {
        const delivery = config.integration.delivery;
        return delivery === null ? null : new SignedHttpEventDelivery(delivery.url, delivery.secret, clock);
      },
    },
    {
      provide: OUTBOX_RELAY,
      inject: [OUTBOX_STORE, EVENT_DELIVERY, CLOCK],
      useFactory: (store: OutboxStore, delivery: EventDelivery | null, clock: Clock) =>
        delivery === null ? null : new OutboxRelay(store, delivery, clock, 'erp'),
    },
    {
      provide: RELAY_TRIGGER,
      inject: [AppConfig, OUTBOX_RELAY, BACKGROUND_TASKS],
      useFactory: (config: AppConfig, relay: OutboxRelay | null, background: BackgroundTasks) => {
        if (relay === null || !config.integration.relayAfterRequest) return null;
        const logger = new Logger('OutboxRelay');
        return new RelayTrigger(relay, background, (error) => logger.error(error));
      },
    },
    { provide: APP_INTERCEPTOR, useClass: RelayAfterWriteInterceptor },
  ],
  exports: [OUTBOX_RELAY],
})
export class IntegrationModule {}

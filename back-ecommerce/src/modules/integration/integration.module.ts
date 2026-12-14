import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { SyncCatalogFromErp } from '../catalog/application/sync-catalog-from-erp';
import { ReceiveErpEvent } from './application/receive-erp-event';
import { ErpEventsController } from './infrastructure/http/erp-events.controller';

/**
 * Integración entrante desde back-erp (ADR 0003): verifica la firma y reparte cada evento
 * al módulo que lo consume. Al agregar un consumidor (stock, configuración…), sumarlo aquí.
 */
@Module({
  imports: [CatalogModule],
  controllers: [ErpEventsController],
  providers: [
    {
      provide: ReceiveErpEvent,
      inject: [SyncCatalogFromErp],
      useFactory: (catalog: SyncCatalogFromErp) => new ReceiveErpEvent([catalog]),
    },
  ],
})
export class IntegrationModule {}

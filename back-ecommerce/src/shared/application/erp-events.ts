import { type IntegrationEvent } from '@commerce/contracts';
import { type DomainError, type Result } from '@commerce/kernel';

/** Resultado de procesar un evento del ERP (todos se responden 2xx al relay). */
export type ErpEventOutcome = 'applied' | 'duplicate' | 'stale';

/**
 * Consumidor de eventos del ERP que ofrece cada módulo (catálogo, stock, configuración…).
 * Debe ser **idempotente** (deduplicar por `eventId`) y tolerar desorden (versiones).
 * Un error de tipo `conflict` le indica al ERP que reintente más tarde.
 */
export interface ErpEventHandler {
  readonly eventTypes: readonly IntegrationEvent['eventType'][];
  handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>>;
}

export const ERP_EVENT_HANDLERS = Symbol('ErpEventHandlers');

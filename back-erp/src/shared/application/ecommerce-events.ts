import { type IntegrationEvent } from '@commerce/contracts';
import { type DomainError, type Result } from '@commerce/kernel';

/** Resultado de procesar un evento del e-commerce (todos se responden 2xx al relay). */
export type EcommerceEventOutcome = 'applied' | 'duplicate' | 'stale';

/**
 * Consumidor de eventos del e-commerce que ofrece cada módulo del ERP (aprobaciones; luego
 * pedidos, devoluciones, reclamos…). Debe ser **idempotente** y tolerar desorden. Un error de
 * tipo `conflict` le indica al e-commerce que reintente más tarde.
 */
export interface EcommerceEventHandler {
  readonly eventTypes: readonly IntegrationEvent['eventType'][];
  handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>>;
}

/**
 * Evento de integración listo para `outbox_events` (patrón Outbox, ADR 0003): se escribe en la
 * misma transacción que el cambio de negocio. El relay que lo entrega al ERP llega con la fase 3;
 * mientras tanto queda pendiente (`published_at` nulo).
 */
export interface OutboxMessage {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  /** Solo el payload, ya validado con su contrato de `@commerce/contracts` (el relay arma el sobre). */
  readonly payload: unknown;
  readonly occurredAt: Date;
}

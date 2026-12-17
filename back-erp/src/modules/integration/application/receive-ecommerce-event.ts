import { parseIntegrationEvent } from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';

export interface ReceivedEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly outcome: EcommerceEventOutcome;
}

/** Si alguno aplicó algo, el evento se aplicó; si no, repetido; si todos lo ignoraron, atrasado. */
const combine = (outcomes: readonly EcommerceEventOutcome[]): EcommerceEventOutcome =>
  outcomes.includes('applied') ? 'applied' : outcomes.includes('duplicate') ? 'duplicate' : 'stale';

/**
 * Recibe un evento del e-commerce ya autenticado (firma verificada): lo valida con su contrato y
 * lo entrega, **en orden**, a cada módulo que lo consume (p. ej. `OrderPaid`: inventario confirma
 * la reserva y luego ventas crea el pedido y lo asigna a un almacén). Cada consumidor es
 * idempotente: si uno falla, se responde el error y el reintento vuelve a pasar por todos. Los
 * eventos sin consumidor se rechazan (422) para que queden en el outbox del e-commerce y se puedan
 * reenviar cuando exista el consumidor.
 */
export class ReceiveEcommerceEvent {
  private readonly handlers = new Map<string, EcommerceEventHandler[]>();

  constructor(handlers: readonly EcommerceEventHandler[]) {
    for (const handler of handlers) {
      for (const eventType of handler.eventTypes) {
        this.handlers.set(eventType, [...(this.handlers.get(eventType) ?? []), handler]);
      }
    }
  }

  async execute(raw: unknown): Promise<Result<ReceivedEvent, DomainError>> {
    const parsed = parseIntegrationEvent(raw);
    if (!parsed.ok) {
      return err(
        DomainError.validation('integration.invalid_event', 'El evento no cumple su contrato.', {
          reason: parsed.reason,
          issues: parsed.issues,
        }),
      );
    }
    const event = parsed.event;
    // El contrato fija el productor de cada tipo de evento (`producer: 'ecommerce'`).
    const handlers = this.handlers.get(event.eventType) ?? [];
    if (handlers.length === 0) {
      return err(
        DomainError.businessRule(
          'integration.unsupported_event',
          `No hay consumidor para ${event.eventType}.`,
          {
            eventType: event.eventType,
          },
        ),
      );
    }
    const outcomes: EcommerceEventOutcome[] = [];
    for (const handler of handlers) {
      const handled = await handler.handle(event);
      if (!handled.ok) return handled;
      outcomes.push(handled.value);
    }
    return ok({ eventId: event.eventId, eventType: event.eventType, outcome: combine(outcomes) });
  }
}

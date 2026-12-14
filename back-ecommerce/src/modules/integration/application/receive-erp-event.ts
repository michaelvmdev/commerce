import { parseIntegrationEvent } from '@commerce/contracts';
import { DomainError, err, map, type Result } from '@commerce/kernel';
import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';

export interface ReceivedEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly outcome: ErpEventOutcome;
}

/**
 * Recibe un evento del ERP ya autenticado (firma verificada): lo valida con su contrato y
 * lo entrega al módulo que lo consume. Los eventos sin consumidor se rechazan (422) para
 * que queden en el outbox del ERP y se puedan reenviar cuando exista el consumidor.
 */
export class ReceiveErpEvent {
  private readonly handlers = new Map<string, ErpEventHandler>();

  constructor(handlers: readonly ErpEventHandler[]) {
    for (const handler of handlers) {
      for (const eventType of handler.eventTypes) this.handlers.set(eventType, handler);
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
    // El contrato fija el productor de cada tipo de evento (`producer: 'erp'`).
    const handler = this.handlers.get(event.eventType);
    if (handler === undefined) {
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
    return map(await handler.handle(event), (outcome) => ({
      eventId: event.eventId,
      eventType: event.eventType,
      outcome,
    }));
  }
}

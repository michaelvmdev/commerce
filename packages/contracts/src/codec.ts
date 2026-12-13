import { type z } from 'zod';
import { type EventMetadata } from './envelope';
import { integrationEventSchemas, type IntegrationEvent, type IntegrationEventKey } from './events';

export type ParseResult =
  | { readonly ok: true; readonly event: IntegrationEvent }
  | {
      readonly ok: false;
      readonly reason: 'not_an_object' | 'unknown_event' | 'invalid';
      readonly issues: string[];
    };

/**
 * Valida un evento recibido (cola, webhook interno). Nunca confía en el productor:
 * eventos desconocidos o inválidos se rechazan y van a revisión, no se procesan a medias.
 */
export function parseIntegrationEvent(raw: unknown): ParseResult {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, reason: 'not_an_object', issues: ['El evento no es un objeto'] };
  }
  const { eventType, eventVersion } = raw as { eventType?: unknown; eventVersion?: unknown };
  const key = `${String(eventType)}@${String(eventVersion)}`;
  if (!(key in integrationEventSchemas)) {
    return { ok: false, reason: 'unknown_event', issues: [`Evento desconocido: ${key}`] };
  }
  const parsed = integrationEventSchemas[key as IntegrationEventKey].safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'invalid',
      issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`),
    };
  }
  return { ok: true, event: parsed.data };
}

/**
 * Crea un evento validado para publicarlo (el productor también valida: un evento
 * inválido es un bug que debe fallar en la prueba, no en el consumidor).
 */
export function createIntegrationEvent<S extends z.ZodObject>(
  schema: S,
  metadata: EventMetadata,
  payload: z.infer<S>['payload'],
): z.infer<S> {
  const shape = schema.shape as Record<string, { value?: unknown }>;
  const occurredAt =
    metadata.occurredAt instanceof Date ? metadata.occurredAt.toISOString() : metadata.occurredAt;
  return schema.parse({
    eventId: metadata.eventId,
    eventType: shape['eventType']?.value,
    eventVersion: shape['eventVersion']?.value,
    producer: shape['producer']?.value,
    occurredAt,
    ...(metadata.correlationId === undefined ? {} : { correlationId: metadata.correlationId }),
    payload,
  });
}

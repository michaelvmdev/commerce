import { z } from 'zod';

/** Sistema que publica el evento. */
export const producerSchema = z.enum(['erp', 'ecommerce']);
export type Producer = z.infer<typeof producerSchema>;

/**
 * Sobre común de TODO evento de integración (doc 12 §4). Se guarda en `outbox_events`
 * y el consumidor lo deduplica por `eventId` en `processed_events`.
 * Los cambios incompatibles en el payload crean una NUEVA versión del evento.
 */
export function defineEvent<const T extends string, const V extends number, P extends z.ZodType>(
  eventType: T,
  eventVersion: V,
  producer: Producer,
  payload: P,
) {
  return z
    .object({
      eventId: z.uuid(),
      eventType: z.literal(eventType),
      eventVersion: z.literal(eventVersion),
      producer: z.literal(producer),
      occurredAt: z.iso.datetime({ offset: true }),
      correlationId: z.string().min(1).max(80).optional(),
      payload,
    })
    .strict();
}

/** Campos comunes que el productor rellena al crear un evento. */
export interface EventMetadata {
  eventId: string;
  occurredAt: Date | string;
  correlationId?: string;
}

export const itemStatusSchema = z.enum(['active', 'inactive', 'archived']);
export const taxCategorySchema = z.enum(['gravado', 'exonerado', 'inafecto']);
/** Céntimos enteros (seguros en JavaScript). */
export const centsSchema = z.int().nonnegative();
export const currencySchema = z.enum(['PEN', 'USD']);

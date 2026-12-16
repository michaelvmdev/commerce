import { type Prisma } from '../../../generated/prisma/client';
import { type OutboxMessage } from '../../application/outbox';

/** Escribe eventos de integración en `outbox_events` dentro de la transacción del cambio (ADR 0003). */
export async function writeOutbox(
  tx: Prisma.TransactionClient,
  messages: readonly OutboxMessage[],
): Promise<void> {
  if (messages.length === 0) return;
  await tx.outboxEvent.createMany({
    data: messages.map((message) => ({
      id: message.eventId,
      aggregateType: message.aggregateType,
      aggregateId: message.aggregateId,
      eventType: message.eventType,
      eventVersion: message.eventVersion,
      payload: message.payload as Prisma.InputJsonValue,
      occurredAt: message.occurredAt,
    })),
  });
}

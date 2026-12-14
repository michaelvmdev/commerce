import { type Prisma } from '../../../generated/prisma/client';

/** Evento de integración listo para `outbox_events` (el relay arma el sobre al publicar). */
export interface OutboxRecord {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly occurredAt: Date;
  readonly correlationId?: string;
}

/**
 * Patrón Outbox (CLAUDE.md): se escribe **dentro de la transacción** del cambio de negocio,
 * así nunca se publica un evento de algo que no se guardó ni se pierde uno que sí.
 */
export async function writeOutbox(
  tx: Prisma.TransactionClient,
  records: readonly OutboxRecord[],
): Promise<void> {
  if (records.length === 0) return;
  await tx.outboxEvent.createMany({
    data: records.map((record) => ({
      id: record.eventId,
      aggregateType: record.aggregateType,
      aggregateId: record.aggregateId,
      eventType: record.eventType,
      eventVersion: record.eventVersion,
      payload: record.payload as Prisma.InputJsonValue,
      correlationId: record.correlationId ?? null,
      occurredAt: record.occurredAt,
    })),
  });
}

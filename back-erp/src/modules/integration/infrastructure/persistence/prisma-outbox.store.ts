import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type OutboxFailure,
  type OutboxStore,
  type PendingOutboxEvent,
} from '../../application/outbox-relay';

interface ClaimedRow {
  id: string;
  event_type: string;
  event_version: number;
  payload: unknown;
  occurred_at: Date;
  correlation_id: string | null;
  attempts: number;
}

/** `outbox_events` con "lease" por `next_attempt_at` (ADR 0003). */
@Injectable()
export class PrismaOutboxStore implements OutboxStore {
  constructor(private readonly prisma: PrismaService) {}

  async claimDue(
    limit: number,
    now: Date,
    leaseUntil: Date,
    maxAttempts: number,
  ): Promise<PendingOutboxEvent[]> {
    // SKIP LOCKED + mover next_attempt_at al fin del lease: el Cron y el disparo tras la
    // request pueden correr a la vez sin tomar el mismo evento.
    const rows = await this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE outbox_events AS o
         SET next_attempt_at = ${leaseUntil}
       WHERE o.id IN (
             SELECT id FROM outbox_events
              WHERE published_at IS NULL
                AND attempts < ${maxAttempts}
                AND next_attempt_at <= ${now}
              ORDER BY occurred_at, id
              LIMIT ${limit}
                FOR UPDATE SKIP LOCKED)
      RETURNING o.id, o.event_type, o.event_version, o.payload, o.occurred_at, o.correlation_id, o.attempts`;
    return rows
      .map((row) => ({
        id: row.id,
        eventType: row.event_type,
        eventVersion: row.event_version,
        payload: row.payload,
        occurredAt: row.occurred_at,
        correlationId: row.correlation_id,
        attempts: row.attempts,
      }))
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id));
  }

  async markPublished(id: string, at: Date): Promise<void> {
    await this.prisma.outboxEvent.update({ where: { id }, data: { publishedAt: at, lastError: null } });
  }

  async markFailed(id: string, failure: OutboxFailure): Promise<void> {
    await this.prisma.outboxEvent.update({
      where: { id },
      data: { attempts: failure.attempts, lastError: failure.error, nextAttemptAt: failure.nextAttemptAt },
    });
  }
}

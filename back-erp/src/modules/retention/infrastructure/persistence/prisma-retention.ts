import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type RetentionAuditLog, type RetentionStore } from '../../application/purge';
import { type ErpRetentionCode, type RetentionRun } from '../../domain/retention-policy';

type Statement = (db: PrismaService, cutoff: Date, limit: number) => Promise<number>;

/**
 * Una sentencia por regla, acotada por lote (`ctid` en una subconsulta con `LIMIT`) para que
 * cada corrida sea corta. Índices de apoyo en la migración `20261225000000_retention_indexes`.
 */
const STATEMENTS: Record<ErpRetentionCode, Statement> = {
  outbox_published: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM outbox_events WHERE ctid IN (
      SELECT ctid FROM outbox_events WHERE published_at < ${cutoff} LIMIT ${limit})`,
  processed_events: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM processed_events WHERE ctid IN (
      SELECT ctid FROM processed_events WHERE processed_at < ${cutoff} LIMIT ${limit})`,
  user_login_attempts: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM user_login_attempts WHERE ctid IN (
      SELECT ctid FROM user_login_attempts WHERE attempted_at < ${cutoff} LIMIT ${limit})`,
  user_refresh_tokens: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM user_refresh_tokens WHERE ctid IN (
      SELECT ctid FROM user_refresh_tokens WHERE expires_at < ${cutoff} LIMIT ${limit})`,
  idempotency_keys: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM idempotency_keys WHERE ctid IN (
      SELECT ctid FROM idempotency_keys WHERE expires_at < ${cutoff} LIMIT ${limit})`,
  staff_alert_digests: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM staff_alert_digests WHERE ctid IN (
      SELECT ctid FROM staff_alert_digests WHERE created_at < ${cutoff} LIMIT ${limit})`,
};

@Injectable()
export class PrismaRetentionStore implements RetentionStore {
  constructor(private readonly prisma: PrismaService) {}

  apply(code: ErpRetentionCode, cutoff: Date, limit: number): Promise<number> {
    return STATEMENTS[code](this.prisma, cutoff, limit);
  }
}

/** Cada corrida queda en `audit_logs` (solo inserción): actor `system`, acción `retention.purge`. */
@Injectable()
export class PrismaRetentionAuditLog implements RetentionAuditLog {
  constructor(private readonly prisma: PrismaService) {}

  async record(run: RetentionRun): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorType: 'system',
        action: 'retention.purge',
        entityType: 'retention_run',
        entityId: run.id,
        after: run as unknown as Prisma.InputJsonValue,
        occurredAt: new Date(run.finishedAt),
      },
    });
  }
}

import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type RetentionAuditLog, type RetentionStore } from '../../application/purge';
import { type EcommerceRetentionCode, type RetentionRun } from '../../domain/retention-policy';

type Statement = (db: PrismaService, cutoff: Date, limit: number) => Promise<number>;

/**
 * Una sentencia por regla, acotada por lote (`ctid`/`id` en una subconsulta con `LIMIT`) para
 * que cada corrida sea corta. Las de `scrub` solo eligen filas que aún tienen el dato, así cada
 * lote avanza. Índices de apoyo en la migración `20261225000000_retention_indexes`.
 */
const STATEMENTS: Record<EcommerceRetentionCode, Statement> = {
  outbox_published: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM outbox_events WHERE ctid IN (
      SELECT ctid FROM outbox_events WHERE published_at < ${cutoff} LIMIT ${limit})`,
  processed_events: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM processed_events WHERE ctid IN (
      SELECT ctid FROM processed_events WHERE processed_at < ${cutoff} LIMIT ${limit})`,
  payment_webhook_events: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM payment_webhook_events WHERE ctid IN (
      SELECT ctid FROM payment_webhook_events WHERE received_at < ${cutoff} LIMIT ${limit})`,
  customer_login_attempts: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM customer_login_attempts WHERE ctid IN (
      SELECT ctid FROM customer_login_attempts WHERE attempted_at < ${cutoff} LIMIT ${limit})`,
  customer_refresh_tokens: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM customer_refresh_tokens WHERE ctid IN (
      SELECT ctid FROM customer_refresh_tokens WHERE expires_at < ${cutoff} LIMIT ${limit})`,
  email_verifications: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM email_verifications WHERE ctid IN (
      SELECT ctid FROM email_verifications WHERE expires_at < ${cutoff} LIMIT ${limit})`,
  password_resets: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM password_resets WHERE ctid IN (
      SELECT ctid FROM password_resets WHERE expires_at < ${cutoff} LIMIT ${limit})`,
  payment_attempt_network: (db, cutoff, limit) => db.$executeRaw`
    UPDATE payment_attempts SET ip = NULL, user_agent = NULL WHERE id IN (
      SELECT id FROM payment_attempts
      WHERE created_at < ${cutoff} AND (ip IS NOT NULL OR user_agent IS NOT NULL) LIMIT ${limit})`,
  order_network: (db, cutoff, limit) => db.$executeRaw`
    UPDATE orders SET ip = NULL, user_agent = NULL WHERE id IN (
      SELECT id FROM orders
      WHERE placed_at < ${cutoff} AND (ip IS NOT NULL OR user_agent IS NOT NULL) LIMIT ${limit})`,
  // Los pendientes de reintento (`next_attempt_at`) aún necesitan sus variables.
  notification_variables: (db, cutoff, limit) => db.$executeRaw`
    UPDATE notification_log SET variables = NULL WHERE id IN (
      SELECT id FROM notification_log
      WHERE queued_at < ${cutoff} AND variables IS NOT NULL AND next_attempt_at IS NULL
        AND NOT starts_with(idempotency_key, 'complaint_')
      LIMIT ${limit})`,
  notification_log: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM notification_log WHERE id IN (
      SELECT id FROM notification_log
      WHERE queued_at < ${cutoff} AND next_attempt_at IS NULL
        AND NOT starts_with(idempotency_key, 'complaint_')
      LIMIT ${limit})`,
  support_inbound_emails: (db, cutoff, limit) => db.$executeRaw`
    DELETE FROM support_inbound_emails WHERE id IN (
      SELECT id FROM support_inbound_emails WHERE created_at < ${cutoff} LIMIT ${limit})`,
};

@Injectable()
export class PrismaRetentionStore implements RetentionStore {
  constructor(private readonly prisma: PrismaService) {}

  apply(code: EcommerceRetentionCode, cutoff: Date, limit: number): Promise<number> {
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

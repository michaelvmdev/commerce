import { Injectable } from '@nestjs/common';
import { NO_STAFF_ALERT_FINDING, STAFF_ALERT_ITEMS_LIMIT, type StaffAlertFinding } from '@commerce/contracts';
import { limaDate } from '@commerce/peru';
import { Prisma } from '../../../../generated/prisma/client';
import { type OutboxMessage } from '../../../../shared/application/outbox';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type AlertSource, type StaffAlertReportPublisher } from '../../application/staff-alerts';
import { type EcommerceAlertCode } from '../../domain/staff-alerts';

interface AlertContext {
  readonly now: Date;
  /** Fecha de Lima de `now` (`2026-12-18`). */
  readonly today: string;
}

/** Fecha (sin hora) como medianoche de Lima, para mostrar ese mismo día. */
const limaMidnight = (column: Prisma.Sql) => Prisma.sql`(${column}::timestamp AT TIME ZONE 'America/Lima')`;

const ARCO_TYPE = Prisma.sql`CASE r.type
  WHEN 'access' THEN 'Acceso' WHEN 'rectification' THEN 'Rectificación'
  WHEN 'cancellation' THEN 'Cancelación' ELSE 'Oposición' END`;

/**
 * Cada consulta devuelve los casos con `id`, `label` y `at` (vencimiento o desde cuándo espera).
 * El tipo exige una por regla del dominio.
 */
const HITS: Record<EcommerceAlertCode, (ctx: AlertContext) => Prisma.Sql> = {
  'data_requests.overdue': ({ today }) => Prisma.sql`
      SELECT r.id::text AS id, ${ARCO_TYPE} || ' · ' || r.email AS label, ${limaMidnight(Prisma.sql`r.due_at`)} AS at
        FROM data_subject_requests r
       WHERE r.status IN ('received', 'in_progress') AND r.due_at < ${today}::date`,
  'data_requests.due_soon': ({ today }) => Prisma.sql`
      SELECT r.id::text AS id, ${ARCO_TYPE} || ' · ' || r.email AS label, ${limaMidnight(Prisma.sql`r.due_at`)} AS at
        FROM data_subject_requests r
       WHERE r.status IN ('received', 'in_progress')
         AND r.due_at BETWEEN ${today}::date AND ${today}::date + 3`,
  'returns.pending_approval': () => Prisma.sql`
      SELECT r.id::text AS id, 'Devolución #' || r.number || ' · pedido #' || o.number AS label, r.created_at AS at
        FROM return_requests r
        JOIN orders o ON o.id = r.order_id
       WHERE r.status = 'requested'`,
  'reviews.to_moderate': () => Prisma.sql`
      SELECT r.id::text AS id,
             r.rating || '★ · ' || p.title || CASE WHEN r.status = 'flagged' THEN ' · reportada' ELSE '' END AS label,
             CASE WHEN r.status = 'flagged'
                  THEN (SELECT min(rr.created_at) FROM review_reports rr WHERE rr.review_id = r.id AND rr.status = 'open')
                  ELSE coalesce(r.edited_at, r.created_at) END AS at
        FROM reviews r
        JOIN products p ON p.id = r.product_id
       WHERE r.status = 'pending'
          OR (r.status = 'flagged' AND EXISTS (SELECT 1 FROM review_reports rr WHERE rr.review_id = r.id AND rr.status = 'open'))`,
  'feedback.follow_ups_open': () => Prisma.sql`
      SELECT f.id::text AS id,
             s.name || ' · ' || r.score || ' pts · ' || i.email
               || CASE WHEN f.due_at < now() THEN ' · vencido' ELSE '' END AS label,
             f.created_at AS at
        FROM survey_follow_ups f
        JOIN survey_responses r ON r.id = f.response_id
        JOIN surveys s ON s.id = r.survey_id
        JOIN survey_invitations i ON i.id = r.invitation_id
       WHERE f.status = 'open'`,
  'support.first_response_overdue': () => Prisma.sql`
      SELECT t.id::text AS id,
             'TCK-' || lpad(t.number::text, 6, '0') || ' · ' || t.priority || ' · ' || t.subject AS label,
             t.first_response_due_at AS at
        FROM support_tickets t
       WHERE t.status = 'open' AND t.first_responded_at IS NULL AND t.first_response_due_at < now()`,
  'support.resolution_overdue': () => Prisma.sql`
      SELECT t.id::text AS id,
             'TCK-' || lpad(t.number::text, 6, '0') || ' · ' || t.priority || ' · ' || t.subject AS label,
             t.resolution_due_at AS at
        FROM support_tickets t
       WHERE t.status = 'open' AND t.resolution_due_at < now()`,
  'support.unassigned': () => Prisma.sql`
      SELECT t.id::text AS id, 'TCK-' || lpad(t.number::text, 6, '0') || ' · ' || t.subject AS label,
             t.created_at AS at
        FROM support_tickets t
       WHERE t.status = 'open' AND t.assignee_staff_id IS NULL`,
  'questions.to_handle': () => Prisma.sql`
      SELECT q.id::text AS id,
             p.title || CASE WHEN q.status = 'pending' THEN ' · por moderar'
                             WHEN q.answers_count = 0 THEN ' · sin responder'
                             ELSE ' · respuesta por moderar' END AS label,
             coalesce((SELECT min(a.created_at) FROM product_answers a
                        WHERE a.question_id = q.id AND a.status = 'pending'), q.created_at) AS at
        FROM product_questions q
        JOIN products p ON p.id = q.product_id
       WHERE q.status = 'pending'
          OR (q.status = 'approved' AND q.answers_count = 0)
          OR (q.status = 'approved' AND EXISTS (SELECT 1 FROM product_answers a
                                                 WHERE a.question_id = q.id AND a.status = 'pending'))`,
  'returns.to_refund': () => Prisma.sql`
      SELECT r.id::text AS id, 'Devolución #' || r.number || ' · pedido #' || o.number AS label, r.inspected_at AS at
        FROM return_requests r
        JOIN orders o ON o.id = r.order_id
       WHERE r.status = 'inspected'`,
  'payments.disputes_open': () => Prisma.sql`
      SELECT d.id::text AS id, 'Pedido #' || o.number || COALESCE(' · ' || d.reason, '') AS label,
             COALESCE(d.evidence_due_at, d.opened_at) AS at
        FROM disputes d
        JOIN payments p ON p.id = d.payment_id
        JOIN orders o ON o.id = p.order_id
       WHERE d.status = 'open'`,
  // Sin respuesta de Culqi hace más de 1 h, o fallidos en la última semana.
  'payments.refunds_unresolved': ({ now }) => Prisma.sql`
      SELECT f.id::text AS id,
             'Pedido #' || o.number || ' · ' || CASE f.status WHEN 'failed' THEN 'falló' ELSE 'sin confirmar' END AS label,
             f.created_at AS at
        FROM refunds f
        JOIN orders o ON o.id = f.order_id
       WHERE (f.status IN ('pending', 'processing') AND f.created_at < ${now}::timestamptz - interval '1 hour')
          OR (f.status = 'failed' AND f.updated_at >= ${now}::timestamptz - interval '7 days')`,
  'payments.reconciliation_exceptions': () => Prisma.sql`
      SELECT to_char(c.date, 'YYYY-MM-DD') AS id, 'Conciliación del ' || to_char(c.date, 'DD/MM/YYYY') AS label,
             ${limaMidnight(Prisma.sql`c.date`)} AS at
        FROM payment_reconciliations c
       WHERE c.status = 'exceptions'`,
  // Ya sin reintentos (`next_attempt_at` nulo). Sin el destinatario: la foto viaja al ERP.
  'notifications.failed': ({ now }) => Prisma.sql`
      SELECT l.id::text AS id, COALESCE(l.subject, '(sin asunto)') AS label, l.queued_at AS at
        FROM notification_log l
       WHERE l.status = 'failed' AND l.next_attempt_at IS NULL
         AND l.queued_at >= ${now}::timestamptz - interval '7 days'`,
  // A los 10 intentos el relay lo estaciona (`OutboxRelay`).
  'integration.outbox_parked': () => Prisma.sql`
      SELECT e.id::text AS id, e.event_type || ' · ' || e.aggregate_type || ' ' || e.aggregate_id AS label,
             e.occurred_at AS at
        FROM outbox_events e
       WHERE e.published_at IS NULL AND e.attempts >= 10`,
};

interface FindingRow {
  total: number;
  oldest: Date | null;
  items: { id: string; label: string; at: string | null }[];
}

@Injectable()
export class PrismaAlertSource implements AlertSource {
  constructor(private readonly prisma: PrismaService) {}

  async find(code: EcommerceAlertCode, context: { now: Date }): Promise<StaffAlertFinding> {
    const hits = HITS[code]({ now: context.now, today: limaDate(context.now) });
    const [row] = await this.prisma.$queryRaw<FindingRow[]>`
      WITH hits AS (${hits})
      SELECT (SELECT count(*)::int FROM hits) AS total,
             (SELECT min(at) FROM hits) AS oldest,
             COALESCE((SELECT json_agg(t ORDER BY t.at NULLS LAST, t.label)
                         FROM (SELECT id, label, at FROM hits ORDER BY at NULLS LAST, label
                               LIMIT ${STAFF_ALERT_ITEMS_LIMIT}) t), '[]'::json) AS items`;
    if (row === undefined) return NO_STAFF_ALERT_FINDING;
    return {
      count: row.total,
      oldestAt: row.oldest,
      items: row.items.map((item) => ({
        id: item.id,
        label: item.label,
        at: item.at === null ? null : new Date(item.at),
      })),
    };
  }
}

@Injectable()
export class PrismaStaffAlertReportPublisher implements StaffAlertReportPublisher {
  constructor(private readonly prisma: PrismaService) {}

  async publish(message: OutboxMessage): Promise<void> {
    await this.prisma.$transaction((tx) => writeOutbox(tx, [message]));
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { STAFF_ALERT_ITEMS_LIMIT, staffAlertSchema } from '@commerce/contracts';
import { limaDate } from '@commerce/peru';
import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type EcommerceEventOutcome } from '../../../../shared/application/ecommerce-events';
import { LOW_STOCK_THRESHOLD } from '../../../inventory/domain/availability';
import {
  type AlertSource,
  type DigestLog,
  type StaffDirectory,
  type StaffRecipient,
  type StoreAlertReport,
  type StoreAlertReports,
} from '../../application/staff-alerts';
import { type AlertFinding, type ErpAlertCode, NO_FINDING } from '../../domain/staff-alerts';

interface AlertContext {
  readonly now: Date;
  /** Fecha de Lima de `now` (`2026-12-18`). */
  readonly today: string;
  readonly userId: string | null;
}

/** Fecha (sin hora) como medianoche de Lima, para que el correo muestre ese mismo día. */
const limaMidnight = (column: Prisma.Sql) => Prisma.sql`(${column}::timestamp AT TIME ZONE 'America/Lima')`;

/**
 * Cada consulta devuelve los casos con `id`, `label` y `at` (vencimiento o desde cuándo espera).
 * El tipo exige una por regla del dominio.
 */
const HITS: Record<ErpAlertCode, (ctx: AlertContext) => Prisma.Sql | null> = {
  'approvals.to_decide': ({ userId }) =>
    userId === null
      ? null
      : Prisma.sql`
        SELECT r.id::text AS id, COALESCE(r.summary ->> 'title', r.document_type) AS label, r.requested_at AS at
          FROM approval_requests r
         WHERE r.status = 'pending'
           AND r.requested_by_user_id <> ${userId}::uuid
           AND (r.levels -> (r.current_level - 1) -> 'roles') ?| ARRAY(
                 SELECT ro.code::text FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id
                  WHERE ur.user_id = ${userId}::uuid)
           AND NOT EXISTS (SELECT 1 FROM approval_decisions d
                            WHERE d.request_id = r.id AND d.decided_by_user_id = ${userId}::uuid)`,
  'complaints.overdue': ({ today }) => Prisma.sql`
        SELECT c.id::text AS id, c.code || ' · ' || c.consumer_name AS label, ${limaMidnight(Prisma.sql`c.due_at`)} AS at
          FROM complaint_cases c
         WHERE c.status IN ('open', 'in_progress') AND c.due_at < ${today}::date`,
  'complaints.due_soon': ({ today }) => Prisma.sql`
        SELECT c.id::text AS id, c.code || ' · ' || c.consumer_name AS label, ${limaMidnight(Prisma.sql`c.due_at`)} AS at
          FROM complaint_cases c
         WHERE c.status IN ('open', 'in_progress')
           AND c.due_at BETWEEN ${today}::date AND ${today}::date + 3`,
  'complaints.unassigned': () => Prisma.sql`
        SELECT c.id::text AS id, c.code || ' · ' || c.consumer_name AS label, c.created_at AS at
          FROM complaint_cases c
         WHERE c.status IN ('open', 'in_progress') AND c.assigned_to_user_id IS NULL`,
  // La asignación corre al recibir `OrderPaid`: 10 min de gracia para no avisar de algo en curso.
  'sales.awaiting_stock': ({ now }) => Prisma.sql`
        SELECT o.id::text AS id, o.number AS label, o.placed_at AS at
          FROM sales_orders o
         WHERE o.status = 'approved' AND o.created_at < ${now}::timestamptz - interval '10 minutes'`,
  'sales.to_dispatch': () => Prisma.sql`
        SELECT o.id::text AS id, o.number AS label, o.placed_at AS at
          FROM sales_orders o
         WHERE o.status IN ('in_fulfillment', 'partially_shipped')`,
  'shipments.late': ({ today }) => Prisma.sql`
        SELECT s.id::text AS id,
               s.number || COALESCE(' · guía ' || s.tracking_number, '') AS label,
               ${limaMidnight(Prisma.sql`s.estimated_to`)} AS at
          FROM shipments s
         WHERE s.status IN ('dispatched', 'in_transit', 'out_for_delivery')
           AND s.estimated_to < ${today}::date`,
  // Rechazados en los últimos 30 días que no se reemplazaron por otro del mismo pedido y tipo.
  'billing.rejected': ({ now }) => Prisma.sql`
        SELECT i.id::text AS id, i.series || '-' || i.number || ' · ' || i.customer_name AS label, i.created_at AS at
          FROM invoices i
         WHERE i.status = 'rejected' AND i.created_at >= ${now}::timestamptz - interval '30 days'
           AND NOT EXISTS (SELECT 1 FROM invoices n
                            WHERE n.sales_order_id = i.sales_order_id AND n.doc_type = i.doc_type
                              AND n.created_at > i.created_at AND n.status <> 'rejected')`,
  // Contingencia del PSE (doc 17 §3.14): los plazos de SUNAT corren.
  'billing.not_accepted': ({ now }) => Prisma.sql`
        SELECT i.id::text AS id, i.series || '-' || i.number || ' · ' || i.customer_name AS label, i.created_at AS at
          FROM invoices i
         WHERE i.status IN ('queued', 'sent') AND i.created_at < ${now}::timestamptz - interval '24 hours'`,
  'returns.awaiting_inspection': () => Prisma.sql`
        SELECT r.id::text AS id, r.number || ' · ' || r.customer_name AS label, r.approved_at AS at
          FROM return_receipts r
         WHERE r.status = 'awaiting'`,
  'payables.detractions_overdue': ({ today }) => Prisma.sql`
        SELECT d.id::text AS id, i.series || '-' || i.number || ' · ' || s.legal_name AS label,
               ${limaMidnight(Prisma.sql`d.due_date`)} AS at
          FROM detractions d
          JOIN supplier_invoices i ON i.id = d.supplier_invoice_id
          JOIN suppliers s ON s.id = i.supplier_id
         WHERE d.status = 'pending' AND i.status <> 'cancelled' AND d.due_date < ${today}::date`,
  'payables.detractions_due_soon': ({ today }) => Prisma.sql`
        SELECT d.id::text AS id, i.series || '-' || i.number || ' · ' || s.legal_name AS label,
               ${limaMidnight(Prisma.sql`d.due_date`)} AS at
          FROM detractions d
          JOIN supplier_invoices i ON i.id = d.supplier_invoice_id
          JOIN suppliers s ON s.id = i.supplier_id
         WHERE d.status = 'pending' AND i.status <> 'cancelled'
           AND d.due_date BETWEEN ${today}::date AND ${today}::date + 3`,
  // Doc 14 §6.4: con diferencias, avisar antes de que se presuma la conformidad.
  'payables.conformity_deadline': ({ today }) => Prisma.sql`
        SELECT i.id::text AS id, i.series || '-' || i.number || ' · ' || s.legal_name AS label,
               ${limaMidnight(Prisma.sql`i.conformity_deadline`)} AS at
          FROM supplier_invoices i
          JOIN suppliers s ON s.id = i.supplier_id
         WHERE i.is_negotiable AND i.conformity_status = 'pending' AND i.status <> 'cancelled'
           AND i.match_status = 'exception'
           AND i.conformity_deadline BETWEEN ${today}::date AND ${today}::date + 2`,
  'treasury.batches_to_execute': () => Prisma.sql`
        SELECT b.id::text AS id, b.number || ' · ' || b.currency || ' ' || to_char(b.total_cents / 100.0, 'FM999G999G990D00') AS label,
               b.approved_at AS at
          FROM payment_batches b
         WHERE b.status IN ('approved', 'executing')`,
  'treasury.unreconciled_lines': () => Prisma.sql`
        SELECT l.id::text AS id,
               a.bank_name || ' ' || a.account_number || ' · ' || to_char(l.line_date, 'DD/MM/YYYY') || ' · '
                 || a.currency || ' ' || to_char(l.amount_cents / 100.0, 'FM999G999G990D00') || ' · ' || l.description AS label,
               ${limaMidnight(Prisma.sql`l.line_date`)} AS at
          FROM bank_statement_lines l
          JOIN bank_statements s ON s.id = l.statement_id
          JOIN company_bank_accounts a ON a.id = s.company_bank_account_id
         WHERE l.status = 'unreconciled'`,
  'accounting.posting_issues': () => Prisma.sql`
        SELECT i.id::text AS id,
               i.reference || ' · ' || i.message AS label,
               i.first_seen_at AS at
          FROM posting_issues i`,
  // Comprobante o cuenta por cobrar que no salió tras la venta o la devolución (pasados 15 min).
  'pos.pending_steps': () => Prisma.sql`
        SELECT x.id::text AS id, x.number || ' · ' || coalesce(x.last_error, 'pendiente') AS label, x.created_at AS at
          FROM (SELECT id, number, last_error, created_at, status FROM pos_sales
                UNION ALL
                SELECT id, number, last_error, created_at, status FROM pos_returns) x
         WHERE x.status = 'pending' AND x.created_at < now() - interval '15 minutes'`,
  // Todo recibido (OC recibidas o cerradas) y gastos sin liquidar: el costo del stock está incompleto.
  'customs.pending_liquidation': () => Prisma.sql`
        SELECT f.id::text AS id, f.number || ' · ' || s.legal_name AS label, min(c.created_at) AS at
          FROM import_files f
          JOIN suppliers s ON s.id = f.supplier_id
          JOIN import_costs c ON c.import_file_id = f.id AND c.liquidation_id IS NULL
         WHERE f.status <> 'cancelled'
           AND NOT EXISTS (SELECT 1 FROM import_file_orders fo
                             JOIN purchase_orders po ON po.id = fo.purchase_order_id
                            WHERE fo.import_file_id = f.id AND po.status NOT IN ('received', 'closed_short'))
         GROUP BY f.id, f.number, s.legal_name`,
  'receivables.settlement_exceptions': () => Prisma.sql`
        SELECT s.id::text AS id,
               s.provider || ' ' || s.external_id || ' · ' || to_char(s.settlement_date, 'DD/MM/YYYY') AS label,
               s.created_at AS at
          FROM psp_settlements s
         WHERE s.status = 'exception'`,
  'receivables.closing_exceptions': () => Prisma.sql`
        SELECT to_char(c.date, 'YYYY-MM-DD') AS id,
               'Cierre del ' || to_char(c.date, 'DD/MM/YYYY') || ' · '
                 || jsonb_array_length(c.exceptions) || ' excepciones' AS label,
               ${limaMidnight(Prisma.sql`c.date`)} AS at
          FROM daily_sales_closings c
         WHERE c.status = 'exceptions'`,
  'receivables.customer_overdue': ({ today }) => Prisma.sql`
        SELECT r.id::text AS id, i.series || '-' || i.number || ' · ' || c.name AS label,
               ${limaMidnight(Prisma.sql`min(ri.due_date)`)} AS at
          FROM receivables r
          JOIN invoices i ON i.id = r.invoice_id
          JOIN customers c ON c.id = r.customer_id
          JOIN receivable_installments ri ON ri.receivable_id = r.id
         WHERE r.debtor_kind = 'customer' AND ri.paid_cents < ri.amount_cents AND ri.due_date < ${today}::date
         GROUP BY r.id, i.series, i.number, c.name`,
  'receivables.unidentified_receipts': () => Prisma.sql`
        SELECT p.id::text AS id, p.number || ' · S/ ' || trim(to_char(p.amount_cents / 100.0, 'FM999999990.00')) AS label,
               p.created_at AS at
          FROM customer_receipts p
         WHERE p.status = 'unidentified'`,
  'inventory.low_stock': () => Prisma.sql`
        SELECT v.id::text AS id,
               v.sku || ' · ' || v.name || ' · ' || trim(to_char(s.online_available, 'FM9999999990')) || ' u.' AS label,
               NULL::timestamptz AS at
          FROM stock_summaries s
          JOIN variants v ON v.id = s.variant_id
         WHERE v.status = 'active' AND v.is_sellable AND s.online_available <= ${LOW_STOCK_THRESHOLD}`,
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

  async find(code: ErpAlertCode, context: { now: Date; userId: string | null }): Promise<AlertFinding> {
    const hits = HITS[code]({ ...context, today: limaDate(context.now) });
    if (hits === null) return NO_FINDING;
    const [row] = await this.prisma.$queryRaw<FindingRow[]>`
      WITH hits AS (${hits})
      SELECT (SELECT count(*)::int FROM hits) AS total,
             (SELECT min(at) FROM hits) AS oldest,
             COALESCE((SELECT json_agg(t ORDER BY t.at NULLS LAST, t.label)
                         FROM (SELECT id, label, at FROM hits ORDER BY at NULLS LAST, label
                               LIMIT ${STAFF_ALERT_ITEMS_LIMIT}) t), '[]'::json) AS items`;
    if (row === undefined) return NO_FINDING;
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
export class PrismaStaffDirectory implements StaffDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async activeRecipients(): Promise<StaffRecipient[]> {
    const rows = await this.prisma.$queryRaw<
      { user_id: string; email: string; full_name: string; permissions: string[] }[]
    >`
      SELECT u.id AS user_id, u.email, u.full_name,
             COALESCE(array_agg(DISTINCT rp.permission_code::text)
                        FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
        FROM users u
        LEFT JOIN user_roles ur ON ur.user_id = u.id
        LEFT JOIN role_permissions rp ON rp.role_id = ur.role_id
       WHERE u.status = 'active'
       GROUP BY u.id
       ORDER BY u.email`;
    return rows.map((row) => ({
      userId: row.user_id,
      email: row.email,
      fullName: row.full_name,
      permissions: row.permissions,
    }));
  }
}

const SOURCE = 'ecommerce';
const storedAlertsSchema = z.array(staffAlertSchema);

@Injectable()
export class PrismaStoreAlertReports implements StoreAlertReports {
  private readonly logger = new Logger('StoreAlertReports');

  constructor(private readonly prisma: PrismaService) {}

  async latest(): Promise<StoreAlertReport | null> {
    const row = await this.prisma.staffAlertReport.findUnique({ where: { source: SOURCE } });
    if (row === null) return null;
    const alerts = storedAlertsSchema.safeParse(row.alerts);
    if (!alerts.success) {
      this.logger.error({ issues: alerts.error.issues.slice(0, 3) }, 'Foto de avisos de la tienda ilegible');
      return null;
    }
    return { reportedAt: row.reportedAt, version: Number(row.version), alerts: alerts.data };
  }

  async save(report: StoreAlertReport): Promise<EcommerceEventOutcome> {
    const updated = await this.prisma.$queryRaw<{ version: bigint }[]>`
      INSERT INTO staff_alert_reports (source, reported_at, version, alerts)
      VALUES (${SOURCE}, ${report.reportedAt}, ${BigInt(report.version)}, ${JSON.stringify(report.alerts)}::jsonb)
      ON CONFLICT (source) DO UPDATE
         SET reported_at = EXCLUDED.reported_at, version = EXCLUDED.version,
             alerts = EXCLUDED.alerts, received_at = now()
       WHERE staff_alert_reports.version < EXCLUDED.version
      RETURNING version`;
    if (updated.length > 0) return 'applied';
    const current = await this.prisma.staffAlertReport.findUnique({
      where: { source: SOURCE },
      select: { version: true },
    });
    return current !== null && Number(current.version) === report.version ? 'duplicate' : 'stale';
  }
}

/** Intentos por persona y día (el Cron diario puede correrse de nuevo a mano). */
const MAX_DIGEST_ATTEMPTS = 3;

@Injectable()
export class PrismaDigestLog implements DigestLog {
  constructor(private readonly prisma: PrismaService) {}

  async claim(userId: string, date: string, alertCount: number): Promise<boolean> {
    // Nuevo → se envía; fallido con intentos o «enviando» hace más de 10 min (murió) → se reintenta.
    const claimed = await this.prisma.$queryRaw<unknown[]>`
      INSERT INTO staff_alert_digests (user_id, digest_date, status, alert_count)
      VALUES (${userId}::uuid, ${date}::date, 'sending', ${alertCount})
      ON CONFLICT (user_id, digest_date) DO UPDATE
         SET status = 'sending', attempts = staff_alert_digests.attempts + 1,
             alert_count = EXCLUDED.alert_count, updated_at = now()
       WHERE staff_alert_digests.attempts < ${MAX_DIGEST_ATTEMPTS}
         AND (staff_alert_digests.status = 'failed'
              OR (staff_alert_digests.status = 'sending'
                  AND staff_alert_digests.updated_at < now() - interval '10 minutes'))
      RETURNING 1`;
    return claimed.length > 0;
  }

  async markSent(userId: string, date: string, messageId: string | null): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE staff_alert_digests
         SET status = 'sent', sent_at = now(), message_id = ${messageId}, updated_at = now()
       WHERE user_id = ${userId}::uuid AND digest_date = ${date}::date`;
  }

  async markFailed(userId: string, date: string, error: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE staff_alert_digests
         SET status = 'failed', last_error = ${error}, updated_at = now()
       WHERE user_id = ${userId}::uuid AND digest_date = ${date}::date`;
  }
}

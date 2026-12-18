import { Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type IntegrationEvent,
  type StaffAlert,
  staffAlertsFor,
  staffAlertsNeedAttention,
  sortStaffAlerts,
} from '@commerce/contracts';
import { type Clock, ok, type DomainError, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { EMAIL_SENDER, type EmailSender } from '../../../shared/application/email';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import { CLOCK } from '../../../shared/application/tokens';
import {
  type AlertFinding,
  ERP_ALERT_RULES,
  type ErpAlertCode,
  renderStaffDigest,
  storeReportFreshness,
  type StoreReportFreshness,
  storeReportMissingAlert,
  type StaffAlertRule,
  toStaffAlert,
} from '../domain/staff-alerts';

// ─── Puertos ─────────────────────────────────────────────────────────────────

/** Una consulta por regla (`userId` solo lo usan las reglas personales). */
export interface AlertSource {
  find(
    code: ErpAlertCode,
    context: { readonly now: Date; readonly userId: string | null },
  ): Promise<AlertFinding>;
}

export interface StaffRecipient {
  readonly userId: string;
  readonly email: string;
  readonly fullName: string;
  /** Permisos de sus roles (`erp:` y `ecommerce:`), leídos de la BD. */
  readonly permissions: readonly string[];
}

/** Personal activo y sus permisos (el `iam` del ERP es el único que lo conoce). */
export interface StaffDirectory {
  activeRecipients(): Promise<StaffRecipient[]>;
}

export interface StoreAlertReport {
  readonly reportedAt: Date;
  readonly version: number;
  readonly alerts: readonly StaffAlert[];
}

/** Última foto de avisos de la tienda (`StaffAlertsReported`). */
export interface StoreAlertReports {
  latest(): Promise<StoreAlertReport | null>;
  /** Guarda si es más nueva: `applied`; igual: `duplicate`; más vieja: `stale`. */
  save(report: StoreAlertReport): Promise<EcommerceEventOutcome>;
}

/** Un resumen por persona y día: evita duplicados si el Cron corre dos veces. */
export interface DigestLog {
  /** true si le toca enviarlo a esta corrida (nuevo, fallido con intentos o colgado). */
  claim(userId: string, date: string, alertCount: number): Promise<boolean>;
  markSent(userId: string, date: string, messageId: string | null): Promise<void>;
  markFailed(userId: string, date: string, error: string): Promise<void>;
}

export const ALERT_SOURCE = Symbol('AlertSource');
export const STAFF_DIRECTORY = Symbol('StaffDirectory');
export const STORE_ALERT_REPORTS = Symbol('StoreAlertReports');
export const DIGEST_LOG = Symbol('DigestLog');
/** URL de la bandeja de avisos del backoffice (para el enlace del correo). */
export const ALERTS_INBOX_URL = Symbol('AlertsInboxUrl');

// ─── Cálculo ─────────────────────────────────────────────────────────────────

/** Calcula los avisos de las reglas dadas, en paralelo. */
@Injectable()
export class ErpAlertCalculator {
  constructor(@Inject(ALERT_SOURCE) private readonly source: AlertSource) {}

  async compute(
    rules: readonly StaffAlertRule<ErpAlertCode>[],
    context: { readonly now: Date; readonly userId: string | null },
  ): Promise<StaffAlert[]> {
    const alerts = await Promise.all(
      rules.map(async (rule) => toStaffAlert(rule, await this.source.find(rule.code, context))),
    );
    return alerts.filter((alert): alert is StaffAlert => alert !== null);
  }
}

// ─── Bandeja ─────────────────────────────────────────────────────────────────

export interface StaffAlertsView {
  readonly generatedAt: string;
  readonly alerts: StaffAlert[];
}

export class GetMyStaffAlertsQuery {
  constructor(readonly staff: AuthenticatedStaff) {}
}

/** Los avisos del ERP que puede atender quien consulta (por los permisos de su JWT). */
@QueryHandler(GetMyStaffAlertsQuery)
export class GetMyStaffAlertsHandler implements IQueryHandler<GetMyStaffAlertsQuery, StaffAlertsView> {
  constructor(
    private readonly calculator: ErpAlertCalculator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ staff }: GetMyStaffAlertsQuery): Promise<StaffAlertsView> {
    const now = this.clock.now();
    const granted = new Set(staff.permissions);
    const rules = ERP_ALERT_RULES.filter((rule) => granted.has(rule.permission));
    const alerts = await this.calculator.compute(rules, { now, userId: staff.userId });
    return { generatedAt: now.toISOString(), alerts: sortStaffAlerts(alerts) };
  }
}

// ─── Resumen diario ──────────────────────────────────────────────────────────

export interface DigestRun {
  readonly date: string;
  readonly storeReport: StoreReportFreshness;
  readonly recipients: number;
  readonly sent: number;
  /** Sin nada crítico ni por atender, o ya enviado hoy. */
  readonly skipped: number;
  readonly failed: number;
}

export class SendStaffAlertDigestsCommand {}

/**
 * Un correo por persona activa con los avisos del ERP y de la tienda (la última foto, si tiene
 * menos de 26 h) que sus roles pueden atender. Solo si hay algo crítico o por atender. Si la foto
 * de la tienda no llegó, los administradores reciben un aviso crítico.
 */
@CommandHandler(SendStaffAlertDigestsCommand)
export class SendStaffAlertDigestsHandler implements ICommandHandler<
  SendStaffAlertDigestsCommand,
  DigestRun
> {
  private readonly logger = new Logger('StaffAlertDigests');

  constructor(
    private readonly calculator: ErpAlertCalculator,
    @Inject(STAFF_DIRECTORY) private readonly directory: StaffDirectory,
    @Inject(STORE_ALERT_REPORTS) private readonly reports: StoreAlertReports,
    @Inject(DIGEST_LOG) private readonly log: DigestLog,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
    @Inject(ALERTS_INBOX_URL) private readonly inboxUrl: string,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<DigestRun> {
    const now = this.clock.now();
    const date = limaDate(now);
    const [recipients, report] = await Promise.all([
      this.directory.activeRecipients(),
      this.reports.latest(),
    ]);
    const freshness = storeReportFreshness(report?.reportedAt ?? null, now);
    const storeAlerts: readonly StaffAlert[] =
      report !== null && freshness === 'fresh'
        ? report.alerts
        : [storeReportMissingAlert(report?.reportedAt ?? null)];

    const shared = await this.calculator.compute(
      ERP_ALERT_RULES.filter((rule) => rule.scope === 'shared'),
      { now, userId: null },
    );
    const personalRules = ERP_ALERT_RULES.filter((rule) => rule.scope === 'personal');

    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const recipient of recipients) {
      const granted = new Set(recipient.permissions);
      const personal = await this.calculator.compute(
        personalRules.filter((rule) => granted.has(rule.permission)),
        { now, userId: recipient.userId },
      );
      const alerts = staffAlertsFor([...shared, ...personal, ...storeAlerts], granted);
      if (
        !staffAlertsNeedAttention(alerts) ||
        !(await this.log.claim(recipient.userId, date, alerts.length))
      ) {
        skipped++;
        continue;
      }
      const message = renderStaffDigest({
        recipientName: recipient.fullName,
        date,
        alerts,
        inboxUrl: this.inboxUrl,
      });
      try {
        const receipt = await this.email.send({
          to: recipient.email,
          ...message,
          idempotencyKey: `staff-digest:${recipient.userId}:${date}`,
        });
        await this.log.markSent(recipient.userId, date, receipt.messageId);
        sent++;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn({ userId: recipient.userId, reason }, 'No se pudo enviar el resumen de avisos');
        await this.log.markFailed(recipient.userId, date, reason.slice(0, 500));
        failed++;
      }
    }
    return { date, storeReport: freshness, recipients: recipients.length, sent, skipped, failed };
  }
}

// ─── Foto de la tienda ───────────────────────────────────────────────────────

/** Consumidor de `StaffAlertsReported`: guarda la última foto de avisos de la tienda. */
@Injectable()
export class StaffAlertReportEvents implements EcommerceEventHandler {
  readonly eventTypes = ['StaffAlertsReported'] as const;

  constructor(@Inject(STORE_ALERT_REPORTS) private readonly reports: StoreAlertReports) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType !== 'StaffAlertsReported') return ok('stale');
    const { reportedAt, version, alerts } = event.payload;
    return ok(await this.reports.save({ reportedAt: new Date(reportedAt), version, alerts }));
  }
}

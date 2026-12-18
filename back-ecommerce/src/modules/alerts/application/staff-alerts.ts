import { Inject, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  sortStaffAlerts,
  type StaffAlert,
  type StaffAlertFinding,
  type StaffAlertRule,
  staffAlertsReportedV1,
} from '@commerce/contracts';
import { type Clock, type IdGenerator } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { ECOMMERCE_ALERT_RULES, type EcommerceAlertCode, toStaffAlert } from '../domain/staff-alerts';

/** Una consulta por regla. */
export interface AlertSource {
  find(code: EcommerceAlertCode, context: { readonly now: Date }): Promise<StaffAlertFinding>;
}

/** Escribe la foto diaria en el outbox (el relay la entrega al ERP). */
export interface StaffAlertReportPublisher {
  publish(message: OutboxMessage): Promise<void>;
}

export const ALERT_SOURCE = Symbol('AlertSource');
export const STAFF_ALERT_REPORT_PUBLISHER = Symbol('StaffAlertReportPublisher');

@Injectable()
export class EcommerceAlertCalculator {
  constructor(@Inject(ALERT_SOURCE) private readonly source: AlertSource) {}

  async compute(rules: readonly StaffAlertRule<EcommerceAlertCode>[], now: Date): Promise<StaffAlert[]> {
    const alerts = await Promise.all(
      rules.map(async (rule) => toStaffAlert(rule, await this.source.find(rule.code, { now }))),
    );
    return sortStaffAlerts(alerts.filter((alert): alert is StaffAlert => alert !== null));
  }
}

export interface StaffAlertsView {
  readonly generatedAt: string;
  readonly alerts: StaffAlert[];
}

export class GetMyStaffAlertsQuery {
  constructor(readonly staff: AuthenticatedStaff) {}
}

/** Los avisos de la tienda que puede atender quien consulta (permisos `ecommerce:` de su JWT). */
@QueryHandler(GetMyStaffAlertsQuery)
export class GetMyStaffAlertsHandler implements IQueryHandler<GetMyStaffAlertsQuery, StaffAlertsView> {
  constructor(
    private readonly calculator: EcommerceAlertCalculator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ staff }: GetMyStaffAlertsQuery): Promise<StaffAlertsView> {
    const now = this.clock.now();
    const granted = new Set(staff.permissions);
    const rules = ECOMMERCE_ALERT_RULES.filter((rule) => granted.has(rule.permission));
    return { generatedAt: now.toISOString(), alerts: await this.calculator.compute(rules, now) };
  }
}

export interface StaffAlertReportView {
  readonly eventId: string;
  readonly reportedAt: string;
  readonly alerts: number;
}

export class ReportStaffAlertsCommand {}

/**
 * Foto de todos los avisos de la tienda para el resumen diario del ERP (`StaffAlertsReported@1`),
 * aunque no haya ninguno: así el ERP sabe que la tienda reportó.
 */
@CommandHandler(ReportStaffAlertsCommand)
export class ReportStaffAlertsHandler implements ICommandHandler<
  ReportStaffAlertsCommand,
  StaffAlertReportView
> {
  constructor(
    private readonly calculator: EcommerceAlertCalculator,
    @Inject(STAFF_ALERT_REPORT_PUBLISHER) private readonly publisher: StaffAlertReportPublisher,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(): Promise<StaffAlertReportView> {
    const now = this.clock.now();
    const alerts = await this.calculator.compute(ECOMMERCE_ALERT_RULES, now);
    const eventId = this.ids.next();
    const payload = staffAlertsReportedV1.shape.payload.parse({
      reportedAt: now.toISOString(),
      alerts,
      version: now.getTime(),
    });
    await this.publisher.publish({
      eventId,
      eventType: 'StaffAlertsReported',
      eventVersion: 1,
      aggregateType: 'staff_alert_report',
      aggregateId: 'ecommerce',
      payload,
      occurredAt: now,
    });
    return { eventId, reportedAt: payload.reportedAt, alerts: alerts.length };
  }
}

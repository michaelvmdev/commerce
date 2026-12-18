import { Inject, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, ConcurrencyConflictError, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { CLOCK } from '../../../shared/application/tokens';
import {
  isIsoDate,
  limaDayWindow,
  PaymentReconciliation,
  type PaymentReconciliationProps,
} from '../domain/reconciliation';
import {
  PAYMENT_GATEWAY,
  PAYMENT_RECONCILIATIONS,
  type PaymentGateway,
  type PaymentReconciliationRepository,
  RECONCILIATION_SOURCE,
  type ReconciliationListFilter,
  type ReconciliationSource,
} from './ports';

/**
 * Conciliación operativa diaria con Culqi (doc 04 §6): Vercel Cron la corre cada mañana para el día
 * anterior y el personal puede volver a correrla (tras sincronizar un pago) y darla por revisada.
 */

const notFound = () =>
  err(DomainError.notFound('payments.reconciliation_not_found', 'No hay conciliación de pagos para ese día'));

/** El día anterior a una fecha de Lima. */
export function previousDate(date: IsoDate): IsoDate {
  const instant = new Date(`${date}T00:00:00.000Z`);
  return new Date(instant.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export class RunPaymentReconciliationCommand {
  /** `date` null = ayer en Lima. */
  constructor(readonly date: IsoDate | null) {}
}

@CommandHandler(RunPaymentReconciliationCommand)
export class RunPaymentReconciliationHandler implements ICommandHandler<
  RunPaymentReconciliationCommand,
  Result<PaymentReconciliationProps, DomainError>
> {
  private readonly logger = new Logger(RunPaymentReconciliationHandler.name);

  constructor(
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(RECONCILIATION_SOURCE) private readonly source: ReconciliationSource,
    @Inject(PAYMENT_RECONCILIATIONS) private readonly reconciliations: PaymentReconciliationRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    cmd: RunPaymentReconciliationCommand,
  ): Promise<Result<PaymentReconciliationProps, DomainError>> {
    const now = this.clock.now();
    const today = limaDate(now);
    const date = cmd.date ?? previousDate(today);
    if (!isIsoDate(date) || date > today) {
      return err(
        DomainError.validation(
          'payments.invalid_reconciliation_date',
          'Elige un día válido que no sea futuro (AAAA-MM-DD)',
        ),
      );
    }
    const window = limaDayWindow(date);
    let gatewayCharges;
    let gatewayRefunds;
    try {
      [gatewayCharges, gatewayRefunds] = await Promise.all([
        this.gateway.listCharges(window),
        this.gateway.listRefunds(window),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Conciliación de pagos del ${date} sin datos de Culqi: ${message}`);
      return err(
        DomainError.conflict(
          'payments.reconciliation_gateway_unavailable',
          'No pudimos consultar Culqi; intenta de nuevo en unos minutos',
          { reason: message },
        ),
      );
    }
    const local = await this.source.localFacts({
      window,
      chargeIds: gatewayCharges.map((charge) => charge.chargeId),
      providerRefundIds: gatewayRefunds.map((refund) => refund.refundId),
    });
    const facts = { gatewayCharges, gatewayRefunds, ...local };
    const existing = await this.reconciliations.find(date);
    let reconciliation: PaymentReconciliation;
    let expectedVersion: number | null;
    if (existing === null) {
      reconciliation = PaymentReconciliation.compute(date, facts, now);
      expectedVersion = null;
    } else {
      expectedVersion = existing.version;
      const recomputed = existing.recompute(facts, now);
      if (!recomputed.ok) return recomputed;
      reconciliation = existing;
    }
    try {
      await this.reconciliations.save(reconciliation, expectedVersion);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) {
        return err(
          DomainError.conflict(
            'payments.reconciliation_in_progress',
            'Otra conciliación de ese día está corriendo; intenta de nuevo',
          ),
        );
      }
      throw error;
    }
    const snapshot = reconciliation.snapshot();
    if (snapshot.exceptions.length > 0) {
      this.logger.warn(
        `Conciliación de pagos del ${date}: ${snapshot.exceptions.length} diferencia(s) con Culqi`,
      );
    }
    return ok(snapshot);
  }
}

export class ReviewPaymentReconciliationCommand {
  constructor(
    readonly date: IsoDate,
    readonly staffId: string,
    readonly notes: string | null,
    readonly expectedVersion: number,
  ) {}
}

@CommandHandler(ReviewPaymentReconciliationCommand)
export class ReviewPaymentReconciliationHandler implements ICommandHandler<
  ReviewPaymentReconciliationCommand,
  Result<PaymentReconciliationProps, DomainError>
> {
  constructor(
    @Inject(PAYMENT_RECONCILIATIONS) private readonly reconciliations: PaymentReconciliationRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    cmd: ReviewPaymentReconciliationCommand,
  ): Promise<Result<PaymentReconciliationProps, DomainError>> {
    const reconciliation = isIsoDate(cmd.date) ? await this.reconciliations.find(cmd.date) : null;
    if (reconciliation === null) return notFound();
    const changed = () =>
      err(
        DomainError.conflict(
          'payments.reconciliation_version_mismatch',
          'La conciliación cambió mientras tanto; recárgala',
          { currentVersion: reconciliation.version },
        ),
      );
    if (reconciliation.version !== cmd.expectedVersion) return changed();
    const reviewed = reconciliation.review({ staffId: cmd.staffId, notes: cmd.notes, now: this.clock.now() });
    if (!reviewed.ok) return reviewed;
    try {
      await this.reconciliations.save(reconciliation, cmd.expectedVersion);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return changed();
      throw error;
    }
    return ok(reconciliation.snapshot());
  }
}

export class ListPaymentReconciliationsQuery {
  constructor(readonly filter: ReconciliationListFilter) {}
}

@QueryHandler(ListPaymentReconciliationsQuery)
export class ListPaymentReconciliationsHandler implements IQueryHandler<
  ListPaymentReconciliationsQuery,
  { items: PaymentReconciliationProps[]; total: number }
> {
  constructor(
    @Inject(PAYMENT_RECONCILIATIONS) private readonly reconciliations: PaymentReconciliationRepository,
  ) {}

  execute(
    query: ListPaymentReconciliationsQuery,
  ): Promise<{ items: PaymentReconciliationProps[]; total: number }> {
    return this.reconciliations.list(query.filter);
  }
}

export class GetPaymentReconciliationQuery {
  constructor(readonly date: IsoDate) {}
}

@QueryHandler(GetPaymentReconciliationQuery)
export class GetPaymentReconciliationHandler implements IQueryHandler<
  GetPaymentReconciliationQuery,
  Result<PaymentReconciliationProps, DomainError>
> {
  constructor(
    @Inject(PAYMENT_RECONCILIATIONS) private readonly reconciliations: PaymentReconciliationRepository,
  ) {}

  async execute(
    query: GetPaymentReconciliationQuery,
  ): Promise<Result<PaymentReconciliationProps, DomainError>> {
    const reconciliation = isIsoDate(query.date) ? await this.reconciliations.find(query.date) : null;
    return reconciliation === null ? notFound() : ok(reconciliation.snapshot());
  }
}

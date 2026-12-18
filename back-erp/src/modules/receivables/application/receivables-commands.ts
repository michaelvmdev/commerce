import { Inject, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type ChargeDisputedV1,
  type DisputeResolvedV1,
  type IntegrationEvent,
  type OrderPaidV1,
  type RefundCompletedV1,
} from '@commerce/contracts';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { DailySalesClosing, type DailySalesClosingProps } from '../domain/daily-closing';
import { disputeExternalId, PspReceivable } from '../domain/psp-receivable';
import { PspSettlement, type PspSettlementProps, type SettlementInput } from '../domain/psp-settlement';
import {
  CLOSING_FACTS,
  type ClosingFactsSource,
  DAILY_CLOSING_REPOSITORY,
  type DailyClosingRepository,
  PSP_RECEIVABLE_REPOSITORY,
  type PspReceivableRepository,
  RECEIVABLES_POLICY,
  type ReceivablesPolicy,
  SETTLEMENT_MATCHING,
  SETTLEMENT_REPOSITORY,
  type SettlementMatching,
  type SettlementRepository,
} from './ports';

const staffRef = (staff: AuthenticatedStaff) => ({ userId: staff.userId, name: staff.name });

const settlementNotFound = () =>
  err(DomainError.notFound('receivables.settlement_not_found', 'No encontramos esa liquidación'));

const settlementChanged = () =>
  err(DomainError.conflict('receivables.version_mismatch', 'Otra persona cambió la liquidación; recárgala'));

const chargeNotFound = () =>
  err(DomainError.conflict('receivables.charge_not_found', 'Aún no llega el cobro de este contracargo'));

const closedMeanwhile = () =>
  err(DomainError.conflict('receivables.closing_closed', 'Ese día ya está cerrado'));

// ─── E-commerce ─────────────────────────────────────────────────────────────

/**
 * Cuenta por cobrar a Culqi (doc 15 §8.3, decisión 3): `OrderPaid` la crea por el cargo (último
 * consumidor, después de que `sales` creó el pedido de venta) y `RefundCompleted` la baja con el
 * reembolso. `ChargeDisputed` la acredita por lo que retiene la pasarela y `DisputeResolved` con
 * `won` lo revierte (con `lost` queda acreditado). Repetidos = `duplicate`; algo de un cargo que
 * aún no llega → conflicto y la tienda reintenta.
 */
@Injectable()
export class ReceivableEvents implements EcommerceEventHandler {
  readonly eventTypes = ['OrderPaid', 'RefundCompleted', 'ChargeDisputed', 'DisputeResolved'] as const;

  constructor(
    @Inject(PSP_RECEIVABLE_REPOSITORY) private readonly receivables: PspReceivableRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType === 'OrderPaid') return this.charge(event.payload);
    if (event.eventType === 'RefundCompleted') return this.refund(event.payload);
    if (event.eventType === 'ChargeDisputed') return this.dispute(event.payload);
    if (event.eventType === 'DisputeResolved') return this.resolution(event.payload);
    return Promise.resolve(
      err(DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`)),
    );
  }

  private async charge(order: OrderPaidV1['payload']): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const payment = order.payment;
    if ((await this.receivables.findByCharge(payment.provider, payment.chargeId)) !== null) {
      return ok('duplicate');
    }
    const built = PspReceivable.fromCharge(
      this.ids.next(),
      {
        provider: payment.provider,
        chargeId: payment.chargeId,
        salesOrderId: await this.receivables.salesOrderIdFor(order.orderId),
        currency: order.currency,
        amountCents: payment.amountCents,
        feeCents: payment.feeCents,
        chargedAt: new Date(order.paidAt),
      },
      this.clock.now(),
    );
    if (!built.ok) return built;
    return ok((await this.receivables.create(built.value)) ? 'applied' : 'duplicate');
  }

  private async refund(
    refund: RefundCompletedV1['payload'],
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const receivable = await this.receivables.findForEcommerceOrder(refund.orderId);
    if (receivable === null) {
      return err(
        DomainError.conflict('receivables.charge_not_found', 'Aún no llega el cobro de este reembolso'),
      );
    }
    if (receivable.hasCredit('refund', refund.refundId)) return ok('duplicate');
    const expectedVersion = receivable.version;
    const credited = receivable.credit({
      id: this.ids.next(),
      kind: 'refund',
      externalId: refund.refundId,
      returnExternalId: refund.returnId,
      amountCents: refund.amountCents,
      occurredAt: new Date(refund.refundedAt),
    });
    if (!credited.ok) return credited;
    const saved = await this.receivables.addCredit(receivable, credited.value, expectedVersion);
    if (!saved.ok) return saved;
    return ok(saved.value ? 'applied' : 'duplicate');
  }
  private async dispute(
    dispute: ChargeDisputedV1['payload'],
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const receivable = await this.receivables.findByCharge(dispute.provider, dispute.chargeId);
    if (receivable === null) return chargeNotFound();
    const externalId = disputeExternalId(dispute.disputeId);
    if (receivable.hasCredit('chargeback', externalId)) return ok('duplicate');
    const expectedVersion = receivable.version;
    const credited = receivable.credit({
      id: this.ids.next(),
      kind: 'chargeback',
      externalId,
      returnExternalId: null,
      amountCents: dispute.amountCents,
      occurredAt: new Date(dispute.openedAt),
    });
    if (!credited.ok) return credited;
    const saved = await this.receivables.addCredit(receivable, credited.value, expectedVersion);
    if (!saved.ok) return saved;
    return ok(saved.value ? 'applied' : 'duplicate');
  }

  private async resolution(
    resolved: DisputeResolvedV1['payload'],
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const receivable = await this.receivables.findByCharge(resolved.provider, resolved.chargeId);
    if (receivable === null) return chargeNotFound();
    const externalId = disputeExternalId(resolved.disputeId);
    if (!receivable.hasCredit('chargeback', externalId)) {
      return err(
        DomainError.conflict(
          'receivables.chargeback_not_found',
          'Aún no llega el contracargo que se resolvió',
        ),
      );
    }
    // Perdido: el contracargo queda acreditado (la pasarela no devuelve nada).
    if (resolved.outcome === 'lost') return ok('applied');
    if (receivable.hasCredit('reversal', externalId)) return ok('duplicate');
    const expectedVersion = receivable.version;
    const reversed = receivable.reverseChargeback({
      id: this.ids.next(),
      disputeId: resolved.disputeId,
      occurredAt: new Date(resolved.resolvedAt),
    });
    if (!reversed.ok) return reversed;
    const saved = await this.receivables.addCredit(receivable, reversed.value, expectedVersion);
    if (!saved.ok) return saved;
    return ok(saved.value ? 'applied' : 'duplicate');
  }
}

// ─── Liquidaciones ──────────────────────────────────────────────────────────

export class RegisterSettlementCommand {
  constructor(
    readonly settlement: SettlementInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Registra el reporte de liquidación de Culqi y lo cruza con las cuentas por cobrar. */
@CommandHandler(RegisterSettlementCommand)
export class RegisterSettlementHandler implements ICommandHandler<
  RegisterSettlementCommand,
  Result<PspSettlementProps, DomainError>
> {
  constructor(
    @Inject(SETTLEMENT_MATCHING) private readonly matching: SettlementMatching,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: RegisterSettlementCommand): Promise<Result<PspSettlementProps, DomainError>> {
    const built = PspSettlement.register({
      id: this.ids.next(),
      itemIds: command.settlement.items.map(() => this.ids.next()),
      settlement: command.settlement,
      by: staffRef(command.staff),
      now: this.clock.now(),
    });
    if (!built.ok) return built;
    const result = await this.matching.register(built.value, () => this.ids.next());
    return result.ok ? ok(result.value.snapshot()) : result;
  }
}

export class RematchSettlementCommand {
  constructor(
    readonly settlementId: string,
    readonly version: number,
  ) {}
}

/** Vuelve a cruzar las filas que no cruzaron (llegó el cobro o el reembolso que faltaba). */
@CommandHandler(RematchSettlementCommand)
export class RematchSettlementHandler implements ICommandHandler<
  RematchSettlementCommand,
  Result<PspSettlementProps, DomainError>
> {
  constructor(
    @Inject(SETTLEMENT_MATCHING) private readonly matching: SettlementMatching,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: RematchSettlementCommand): Promise<Result<PspSettlementProps, DomainError>> {
    const result = await this.matching.rematch(command.settlementId, command.version, () => this.ids.next());
    return result.ok ? ok(result.value.snapshot()) : result;
  }
}

export class DepositSettlementCommand {
  constructor(
    readonly settlementId: string,
    readonly version: number,
    readonly depositedAt: Date,
    readonly reference: string | null,
  ) {}
}

/** El neto llegó al banco: la liquidación queda depositada. */
@CommandHandler(DepositSettlementCommand)
export class DepositSettlementHandler implements ICommandHandler<
  DepositSettlementCommand,
  Result<PspSettlementProps, DomainError>
> {
  constructor(
    @Inject(SETTLEMENT_REPOSITORY) private readonly settlements: SettlementRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: DepositSettlementCommand): Promise<Result<PspSettlementProps, DomainError>> {
    const settlement = await this.settlements.findById(command.settlementId);
    if (settlement === null) return settlementNotFound();
    if (settlement.version !== command.version) return settlementChanged();
    const deposited = settlement.deposit({
      depositedAt: command.depositedAt,
      reference: command.reference,
      now: this.clock.now(),
    });
    if (!deposited.ok) return deposited;
    if (!(await this.settlements.saveDeposit(settlement, command.version))) return settlementChanged();
    return ok(settlement.snapshot());
  }
}

// ─── Cierre diario ──────────────────────────────────────────────────────────

export class RunDailyClosingCommand {
  /** Sin fecha: el día anterior en Lima (lo que corre el Cron). */
  constructor(readonly date: IsoDate | null) {}
}

/** Calcula (o recalcula) el cierre diario de ventas de una fecha de Lima. */
@CommandHandler(RunDailyClosingCommand)
export class RunDailyClosingHandler implements ICommandHandler<
  RunDailyClosingCommand,
  Result<DailySalesClosingProps, DomainError>
> {
  constructor(
    @Inject(DAILY_CLOSING_REPOSITORY) private readonly closings: DailyClosingRepository,
    @Inject(CLOSING_FACTS) private readonly facts: ClosingFactsSource,
    @Inject(RECEIVABLES_POLICY) private readonly policy: ReceivablesPolicy,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: RunDailyClosingCommand): Promise<Result<DailySalesClosingProps, DomainError>> {
    const now = this.clock.now();
    const today = limaDate(now);
    const date = command.date ?? limaDate(new Date(now.getTime() - 86_400_000));
    if (date > today) {
      return err(DomainError.validation('receivables.invalid_closing_date', 'No se cierra un día futuro'));
    }
    const facts = await this.facts.factsFor(date, await this.policy.closingPolicy(date));
    const existing = await this.closings.find(date);
    let closing: DailySalesClosing;
    if (existing === null) {
      closing = DailySalesClosing.compute(date, facts, now);
    } else {
      const recomputed = existing.recompute(facts, now);
      if (!recomputed.ok) return recomputed;
      closing = existing;
    }
    if (!(await this.closings.save(closing))) return closedMeanwhile();
    return ok(closing.snapshot());
  }
}

export class CloseDailyClosingCommand {
  constructor(
    readonly date: IsoDate,
    readonly notes: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Cierra el día con su último cálculo; con excepciones exige explicar por qué. */
@CommandHandler(CloseDailyClosingCommand)
export class CloseDailyClosingHandler implements ICommandHandler<
  CloseDailyClosingCommand,
  Result<DailySalesClosingProps, DomainError>
> {
  constructor(
    @Inject(DAILY_CLOSING_REPOSITORY) private readonly closings: DailyClosingRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CloseDailyClosingCommand): Promise<Result<DailySalesClosingProps, DomainError>> {
    const closing = await this.closings.find(command.date);
    if (closing === null) {
      return err(
        DomainError.notFound('receivables.closing_not_found', 'Ese día aún no tiene cierre calculado'),
      );
    }
    const closed = closing.close({
      notes: command.notes,
      by: staffRef(command.staff),
      now: this.clock.now(),
    });
    if (!closed.ok) return closed;
    if (!(await this.closings.save(closing))) return closedMeanwhile();
    return ok(closing.snapshot());
  }
}

export class GetDailyClosingQuery {
  constructor(readonly date: IsoDate) {}
}

@QueryHandler(GetDailyClosingQuery)
export class GetDailyClosingHandler implements IQueryHandler<
  GetDailyClosingQuery,
  DailySalesClosingProps | null
> {
  constructor(@Inject(DAILY_CLOSING_REPOSITORY) private readonly closings: DailyClosingRepository) {}

  async execute(query: GetDailyClosingQuery): Promise<DailySalesClosingProps | null> {
    return (await this.closings.find(query.date))?.snapshot() ?? null;
  }
}

import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { ORDER_REPOSITORY, type OrderRepository } from '../../orders/application/ports';
import { type DisputeOutcome, type Payment } from '../domain/payment';
import { mainPayment, type OrderPayments } from './payment-commands';
import {
  DISPUTE_QUERIES,
  type DisputeListFilter,
  type DisputeQueries,
  type DisputeSummary,
  PAYMENT_REPOSITORY,
  type PaymentRepository,
} from './ports';

/**
 * Contracargos (doc 04 §5.2): Culqi avisa por correo o en su panel que el banco del cliente objetó
 * un cargo; el personal lo registra, anota la defensa y el resultado. Cada paso guarda el pago y el
 * pedido en una transacción, y el alta y el resultado van al ERP (`ChargeDisputed`,
 * `DisputeResolved`) para la cuenta por cobrar a Culqi.
 */

const orderNotFound = () => err(DomainError.notFound('orders.not_found', 'No encontramos ese pedido'));
const disputeNotFound = () =>
  err(DomainError.notFound('payments.dispute_not_found', 'No encontramos ese contracargo'));
const changed = () =>
  err(DomainError.conflict('payments.version_mismatch', 'El pago cambió mientras tanto; recárgalo'));

async function view(
  orders: OrderRepository,
  payments: PaymentRepository,
  orderId: string,
): Promise<Result<OrderPayments, DomainError>> {
  const order = await orders.findById(orderId);
  if (order === null) return orderNotFound();
  return ok({
    order: order.snapshot(),
    payments: (await payments.findByOrder(orderId)).map((payment) => payment.snapshot()),
  });
}

export class OpenDisputeCommand {
  constructor(
    readonly orderId: string,
    readonly staffId: string,
    readonly input: {
      readonly amountCents: number;
      readonly reason: string | null;
      readonly providerDisputeId: string | null;
      readonly evidenceDueAt: Date | null;
    },
    readonly expectedOrderVersion: number,
  ) {}
}

@CommandHandler(OpenDisputeCommand)
export class OpenDisputeHandler implements ICommandHandler<
  OpenDisputeCommand,
  Result<OrderPayments, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: OpenDisputeCommand): Promise<Result<OrderPayments, DomainError>> {
    const order = await this.orders.findById(cmd.orderId);
    if (order === null) return orderNotFound();
    if (order.version !== cmd.expectedOrderVersion) {
      return err(
        DomainError.conflict('orders.version_mismatch', 'El pedido cambió; recárgalo', {
          currentVersion: order.version,
        }),
      );
    }
    const payment = await mainPayment(this.payments, order.id);
    if (payment === null) {
      return err(
        DomainError.businessRule(
          'payments.not_disputable',
          'El pedido no tiene un cobro que se pueda objetar',
        ),
      );
    }
    const now = this.clock.now();
    const version = payment.version;
    const opened = payment.openDispute({ disputeId: this.ids.next(), ...cmd.input, now });
    if (!opened.ok) return opened;
    const dispute = payment.activeDispute()!;
    const recorded = order.recordDispute({
      amountCents: dispute.amountCents,
      reason: dispute.reason,
      actor: { type: 'staff', id: cmd.staffId },
      now,
    });
    if (!recorded.ok) return recorded;
    try {
      await this.payments.save(payment, version, { order, expectedVersion: cmd.expectedOrderVersion });
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return changed();
      throw error;
    }
    return view(this.orders, this.payments, order.id);
  }
}

export class SubmitDisputeEvidenceCommand {
  constructor(
    readonly disputeId: string,
    readonly staffId: string,
    readonly notes: string,
  ) {}
}

@CommandHandler(SubmitDisputeEvidenceCommand)
export class SubmitDisputeEvidenceHandler implements ICommandHandler<
  SubmitDisputeEvidenceCommand,
  Result<OrderPayments, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: SubmitDisputeEvidenceCommand): Promise<Result<OrderPayments, DomainError>> {
    const payment = await this.payments.findByDisputeId(cmd.disputeId);
    if (payment === null) return disputeNotFound();
    const version = payment.version;
    const submitted = payment.submitDisputeEvidence({
      disputeId: cmd.disputeId,
      notes: cmd.notes,
      staffId: cmd.staffId,
      now: this.clock.now(),
    });
    if (!submitted.ok) return submitted;
    try {
      await this.payments.save(payment, version);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return changed();
      throw error;
    }
    return view(this.orders, this.payments, payment.orderId);
  }
}

export class ResolveDisputeCommand {
  constructor(
    readonly disputeId: string,
    readonly staffId: string,
    readonly outcome: DisputeOutcome,
  ) {}
}

@CommandHandler(ResolveDisputeCommand)
export class ResolveDisputeHandler implements ICommandHandler<
  ResolveDisputeCommand,
  Result<OrderPayments, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ResolveDisputeCommand): Promise<Result<OrderPayments, DomainError>> {
    const payment: Payment | null = await this.payments.findByDisputeId(cmd.disputeId);
    if (payment === null) return disputeNotFound();
    const order = await this.orders.findById(payment.orderId);
    if (order === null) return orderNotFound();
    const now = this.clock.now();
    const version = payment.version;
    const orderVersion = order.version;
    const resolved = payment.resolveDispute({ disputeId: cmd.disputeId, outcome: cmd.outcome, now });
    if (!resolved.ok) return resolved;
    const recorded = order.recordDisputeResolution({
      outcome: cmd.outcome,
      amountCents: resolved.value.amountCents,
      returnedCents: payment.returnedCents(),
      actor: { type: 'staff', id: cmd.staffId },
      now,
    });
    if (!recorded.ok) return recorded;
    try {
      await this.payments.save(payment, version, { order, expectedVersion: orderVersion });
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return changed();
      throw error;
    }
    return view(this.orders, this.payments, order.id);
  }
}

export class ListDisputesQuery {
  constructor(readonly filter: DisputeListFilter) {}
}

@QueryHandler(ListDisputesQuery)
export class ListDisputesHandler implements IQueryHandler<
  ListDisputesQuery,
  { items: DisputeSummary[]; total: number }
> {
  constructor(@Inject(DISPUTE_QUERIES) private readonly disputes: DisputeQueries) {}

  execute({ filter }: ListDisputesQuery): Promise<{ items: DisputeSummary[]; total: number }> {
    return this.disputes.list(filter);
  }
}

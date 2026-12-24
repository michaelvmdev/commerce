import { Inject, Logger } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  type ICommandHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { EMAIL_SENDER, type EmailSender } from '../../../shared/application/email';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { SetCollectionsHoldCommand } from '../../sales/application/b2b-commands';
import {
  allocateReceipt,
  blockingOffset,
  checkBancarizacion,
  type CollectionActionInput,
  CustomerReceipt,
  dunningKey,
  dunningMessage,
  planDunning,
  type ReceiptInput,
  type ReceiptStatus,
  type RequestedAllocation,
  validateCollectionAction,
} from '../domain/customer-collections';
import {
  type AgingReport,
  BANCARIZACION_THRESHOLD,
  type BancarizacionThreshold,
  COLLECTIONS_READ_MODEL,
  type CollectionsReadModel,
  CUSTOMER_COLLECTIONS,
  type CustomerCollections,
  type CustomerReceivableDetail,
  type CustomerReceivableFilter,
  type CustomerReceivableRow,
  type ReceiptDetail,
  type ReceiptFilter,
  type ReceiptRow,
} from './collections-ports';
import { type Page } from './ports';

const versionMismatch = (version: number) =>
  err(
    DomainError.conflict('receivables.version_mismatch', 'Otra persona cambió el cobro: vuelve a cargarlo', {
      version,
    }),
  );

export interface ReceiptRef {
  readonly id: string;
  readonly number: string;
  readonly status: ReceiptStatus;
  readonly version: number;
}

// ─── Cobros ──────────────────────────────────────────────────────────────────

export class RegisterCustomerReceiptCommand {
  constructor(
    readonly receipt: ReceiptInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Cobro recibido de un cliente B2B, o partida por identificar si no se sabe de quién es (§8.2). */
@CommandHandler(RegisterCustomerReceiptCommand)
export class RegisterCustomerReceiptHandler implements ICommandHandler<
  RegisterCustomerReceiptCommand,
  Result<ReceiptRef, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_COLLECTIONS) private readonly collections: CustomerCollections,
    @Inject(BANCARIZACION_THRESHOLD) private readonly bancarizacion: BancarizacionThreshold,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: RegisterCustomerReceiptCommand): Promise<Result<ReceiptRef, DomainError>> {
    const today = limaDate(this.clock.now());
    const built = CustomerReceipt.register({
      id: this.ids.next(),
      number: 'COB-000000',
      receipt: command.receipt,
      createdByUserId: command.staff.userId,
      today,
    });
    if (!built.ok) return built;
    const props = built.value.snapshot();
    const threshold = await this.bancarizacion.penCents(props.receiptDate);
    const cash = checkBancarizacion(props.medium, props.amountCents, [], threshold);
    if (!cash.ok) return cash;
    const receipt = CustomerReceipt.restore({ ...props, number: await this.collections.nextReceiptNumber() });
    const created = await this.collections.createReceipt(receipt);
    if (!created.ok) return created;
    const s = receipt.snapshot();
    return ok({ id: s.id, number: s.number, status: receipt.status, version: s.version });
  }
}

export class ApplyCustomerReceiptCommand {
  constructor(
    readonly receiptId: string,
    readonly version: number,
    /** Identifica una partida por identificar (o confirma el cliente del cobro). */
    readonly customerId: string | null,
    /** Cuotas y montos indicados por el cliente; null = a la más antigua primero. */
    readonly allocations: readonly RequestedAllocation[] | null,
  ) {}
}

export interface AppliedReceiptResult extends ReceiptRef {
  readonly appliedCents: number;
  readonly availableCents: number;
  readonly allocations: readonly { installmentId: string; receivableId: string; amountCents: number }[];
  /** Si el cliente salió de la retención por cobranza al pagar lo vencido. */
  readonly creditReleased: boolean;
}

/**
 * Identifica y aplica el cobro a cuotas (decisión 5 del doc 15): a las indicadas o a la más
 * antigua primero; lo que sobra queda como saldo a favor en el cobro. Con efectivo revisa la
 * bancarización de cada factura. Si ya no debe nada en el tramo que bloquea, libera el crédito.
 */
@CommandHandler(ApplyCustomerReceiptCommand)
export class ApplyCustomerReceiptHandler implements ICommandHandler<
  ApplyCustomerReceiptCommand,
  Result<AppliedReceiptResult, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_COLLECTIONS) private readonly collections: CustomerCollections,
    @Inject(BANCARIZACION_THRESHOLD) private readonly bancarizacion: BancarizacionThreshold,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: ApplyCustomerReceiptCommand): Promise<Result<AppliedReceiptResult, DomainError>> {
    const current = await this.collections.findReceipt(command.receiptId);
    if (current === null) {
      return err(DomainError.notFound('receivables.receipt_not_found', 'No existe el cobro'));
    }
    if (current.version !== command.version) return versionMismatch(current.version);
    const threshold = await this.bancarizacion.penCents(current.snapshot().receiptDate);
    const applied = await this.collections.applyReceipt({
      receiptId: command.receiptId,
      expectedVersion: command.version,
      customerId: command.customerId,
      plan: (receipt, open) => {
        const allocations = allocateReceipt(receipt.availableCents, open, command.allocations);
        if (!allocations.ok) return allocations;
        const used = new Set(allocations.value.map((allocation) => allocation.installmentId));
        const s = receipt.snapshot();
        const cash = checkBancarizacion(
          s.medium,
          s.amountCents,
          open.filter((installment) => used.has(installment.installmentId)).map((i) => i.invoiceTotalCents),
          threshold,
        );
        return cash.ok ? allocations : cash;
      },
    });
    if (!applied.ok) return applied;
    const { receipt, status, allocations } = applied.value;
    const creditReleased =
      receipt.customerId !== null &&
      allocations.length > 0 &&
      (await this.releaseIfClear(receipt.customerId));
    return ok({
      id: receipt.id,
      number: receipt.number,
      status,
      version: receipt.version,
      appliedCents: receipt.appliedCents,
      availableCents: receipt.amountCents - receipt.appliedCents,
      allocations: allocations.map((a) => ({ ...a })),
      creditReleased,
    });
  }

  private async releaseIfClear(customerId: string): Promise<boolean> {
    const steps = await this.collections.dunningSteps();
    const offset = blockingOffset(steps);
    const today = limaDate(this.clock.now());
    if (offset !== null && (await this.collections.hasDebtOverdueBy(customerId, today, offset))) return false;
    const released: Result<{ changed: boolean }, DomainError> = await this.commandBus.execute(
      new SetCollectionsHoldCommand(customerId, false),
    );
    return released.ok && released.value.changed;
  }
}

// ─── Gestiones de cobranza ──────────────────────────────────────────────────

export class RecordCollectionActionCommand {
  constructor(
    readonly receivableId: string,
    readonly input: CollectionActionInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Llamada, correo, visita o nota con su resultado y la promesa de pago si la hubo (§8.4). */
@CommandHandler(RecordCollectionActionCommand)
export class RecordCollectionActionHandler implements ICommandHandler<
  RecordCollectionActionCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_COLLECTIONS) private readonly collections: CustomerCollections,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: RecordCollectionActionCommand): Promise<Result<{ id: string }, DomainError>> {
    const receivable = await this.collections.customerReceivable(command.receivableId);
    if (receivable === null) {
      return err(DomainError.notFound('receivables.receivable_not_found', 'No existe la cuenta por cobrar'));
    }
    const now = this.clock.now();
    const action = validateCollectionAction(command.input, receivable.balanceCents, limaDate(now));
    if (!action.ok) return action;
    const id = this.ids.next();
    await this.collections.recordAction({
      id,
      receivableId: command.receivableId,
      customerId: receivable.customerId,
      action: action.value,
      performedByUserId: command.staff.userId,
      performedAt: now,
    });
    return ok({ id });
  }
}

// ─── Secuencia de cobranza (Cron) ───────────────────────────────────────────

export interface DunningReport {
  readonly date: IsoDate;
  readonly actions: number;
  readonly emailed: number;
  readonly withoutEmail: number;
  readonly failed: number;
  readonly held: number;
  readonly released: number;
}

export class RunDunningCommand {}

const DUNNING_LIMIT = 500;

/**
 * Cron diario (doc 15 §8.4, decisión 6): a cada cuenta con saldo le toca el último paso de la
 * secuencia −3/0/+7/+15/+30 días que aún no se hizo; los pasos por correo se envían (idempotentes
 * por cuenta y paso) y quedan como gestión del sistema. Los clientes en un tramo que bloquea
 * pasan a `credit_hold`; los retenidos que ya no deben en ese tramo se liberan.
 */
@CommandHandler(RunDunningCommand)
export class RunDunningHandler implements ICommandHandler<RunDunningCommand, DunningReport> {
  private readonly logger = new Logger(RunDunningHandler.name);

  constructor(
    @Inject(CUSTOMER_COLLECTIONS) private readonly collections: CustomerCollections,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(): Promise<DunningReport> {
    const now = this.clock.now();
    const today = limaDate(now);
    const steps = await this.collections.dunningSteps();
    const targets = await this.collections.dunningTargets(DUNNING_LIMIT);
    const done = await this.collections.doneDunning(targets.map((target) => target.receivableId));
    const plan = planDunning(steps, targets, done, today);
    const byReceivable = new Map(targets.map((target) => [target.receivableId, target]));
    let actions = 0;
    let emailed = 0;
    let withoutEmail = 0;
    let failed = 0;
    for (const action of plan.actions) {
      const target = byReceivable.get(action.receivableId)!;
      const letter = dunningMessage({
        customerName: target.customerName,
        invoiceNumber: target.invoiceNumber,
        dueDate: target.oldestDueDate,
        balanceCents: target.balanceCents,
        daysFromDue: action.daysFromDue,
        action: action.step.action,
      });
      let result = `Sin correo del cliente: «${letter.subject}» no se envió`;
      if (target.email !== null) {
        try {
          await this.email.send({
            to: target.email,
            ...letter,
            idempotencyKey: `dunning:${dunningKey(action.receivableId, action.step.id)}`,
          });
          result = `Correo «${letter.subject}» enviado a ${target.email}`;
        } catch (error) {
          failed += 1;
          this.logger.warn(`Cobranza ${target.invoiceNumber}: ${(error as Error).message}`);
          continue;
        }
      }
      const recorded = await this.collections.recordDunning({
        id: this.ids.next(),
        receivableId: action.receivableId,
        customerId: action.customerId,
        step: action.step,
        result,
        performedAt: now,
      });
      if (!recorded) continue;
      actions += 1;
      if (target.email === null) withoutEmail += 1;
      else emailed += 1;
    }
    const holds = new Set(plan.holds);
    let held = 0;
    let released = 0;
    for (const customerId of plan.holds) {
      if (await this.setHold(customerId, true)) held += 1;
    }
    for (const customerId of await this.collections.customersOnHold()) {
      if (!holds.has(customerId) && (await this.setHold(customerId, false))) released += 1;
    }
    return { date: today, actions, emailed, withoutEmail, failed, held, released };
  }

  private async setHold(customerId: string, hold: boolean): Promise<boolean> {
    const result: Result<{ changed: boolean }, DomainError> = await this.commandBus.execute(
      new SetCollectionsHoldCommand(customerId, hold),
    );
    return result.ok && result.value.changed;
  }
}

// ─── Consultas ──────────────────────────────────────────────────────────────

export class ListCustomerReceivablesQuery {
  constructor(readonly filter: Omit<CustomerReceivableFilter, 'today'>) {}
}

@QueryHandler(ListCustomerReceivablesQuery)
export class ListCustomerReceivablesHandler implements IQueryHandler<
  ListCustomerReceivablesQuery,
  Page<CustomerReceivableRow>
> {
  constructor(
    @Inject(COLLECTIONS_READ_MODEL) private readonly read: CollectionsReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(query: ListCustomerReceivablesQuery): Promise<Page<CustomerReceivableRow>> {
    return this.read.listReceivables({ ...query.filter, today: limaDate(this.clock.now()) });
  }
}

export class GetCustomerReceivableQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetCustomerReceivableQuery)
export class GetCustomerReceivableHandler implements IQueryHandler<
  GetCustomerReceivableQuery,
  Result<CustomerReceivableDetail, DomainError>
> {
  constructor(
    @Inject(COLLECTIONS_READ_MODEL) private readonly read: CollectionsReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetCustomerReceivableQuery): Promise<Result<CustomerReceivableDetail, DomainError>> {
    const detail = await this.read.getReceivable(query.id, limaDate(this.clock.now()));
    return detail === null
      ? err(DomainError.notFound('receivables.receivable_not_found', 'No existe la cuenta por cobrar'))
      : ok(detail);
  }
}

export class GetCustomerAgingQuery {}

@QueryHandler(GetCustomerAgingQuery)
export class GetCustomerAgingHandler implements IQueryHandler<GetCustomerAgingQuery, AgingReport> {
  constructor(
    @Inject(COLLECTIONS_READ_MODEL) private readonly read: CollectionsReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(): Promise<AgingReport> {
    return this.read.aging(limaDate(this.clock.now()));
  }
}

export class ListCustomerReceiptsQuery {
  constructor(readonly filter: ReceiptFilter) {}
}

@QueryHandler(ListCustomerReceiptsQuery)
export class ListCustomerReceiptsHandler implements IQueryHandler<
  ListCustomerReceiptsQuery,
  Page<ReceiptRow>
> {
  constructor(@Inject(COLLECTIONS_READ_MODEL) private readonly read: CollectionsReadModel) {}

  execute(query: ListCustomerReceiptsQuery): Promise<Page<ReceiptRow>> {
    return this.read.listReceipts(query.filter);
  }
}

export class GetCustomerReceiptQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetCustomerReceiptQuery)
export class GetCustomerReceiptHandler implements IQueryHandler<
  GetCustomerReceiptQuery,
  Result<ReceiptDetail, DomainError>
> {
  constructor(@Inject(COLLECTIONS_READ_MODEL) private readonly read: CollectionsReadModel) {}

  async execute(query: GetCustomerReceiptQuery): Promise<Result<ReceiptDetail, DomainError>> {
    const detail = await this.read.getReceipt(query.id);
    return detail === null
      ? err(DomainError.notFound('receivables.receipt_not_found', 'No existe el cobro'))
      : ok(detail);
  }
}

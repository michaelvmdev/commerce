import { Inject, Logger } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { formatSoles } from '../../../shared/application/formatting';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  ApprovalRequestClosed,
  type ApprovalRef,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { parseDecimal, toPenCents } from '../../purchasing/domain/amounts';
import {
  type BankAccountChange,
  type BankAccountInput,
  changeCompanyBankAccount,
  type CompanyBankAccountProps,
  newCompanyBankAccount,
} from '../domain/company-bank-account';
import {
  APPROVAL_DOCUMENT_TYPE,
  type BatchLineInput,
  type BatchStatus,
  PaymentBatch,
} from '../domain/payment-batch';
import {
  type BankAccountView,
  type BatchFilter,
  type BatchRow,
  type BatchView,
  type BatchWriteOutcome,
  COMPANY_BANK_ACCOUNTS,
  type CompanyBankAccounts,
  type InstallmentFilter,
  type InstallmentToPay,
  type Page,
  PAYMENT_BATCH_REPOSITORY,
  type PaymentBatchRepository,
  type PaymentFilter,
  type PaymentRow,
  TREASURY_DIRECTORY,
  TREASURY_QUERIES,
  type TreasuryDirectory,
  type TreasuryQueries,
} from './ports';

export interface BatchRef {
  readonly id: string;
  readonly number: string;
  readonly status: BatchStatus;
  readonly totalCents: number;
  readonly version: number;
}

const refOf = (batch: PaymentBatch): BatchRef => {
  const props = batch.toProps();
  return {
    id: props.id,
    number: props.number,
    status: props.status,
    totalCents: props.totalCents,
    version: props.version,
  };
};

const batchNotFound = () =>
  err(DomainError.notFound('treasury.batch_not_found', 'El lote de pagos no existe'));

function writeError(outcome: BatchWriteOutcome, expectedVersion: number) {
  return outcome === 'installment_changed'
    ? err(
        DomainError.conflict(
          'treasury.installment_changed',
          'Una de las cuotas cambió (otro lote o pago la tomó); revisa el lote',
        ),
      )
    : err(
        DomainError.conflict('treasury.version_mismatch', 'El lote cambió desde que lo abriste; recárgalo', {
          expectedVersion,
        }),
      );
}

// ─── Cuentas bancarias de la empresa ─────────────────────────────────────────

export class CreateCompanyBankAccountCommand {
  constructor(readonly input: BankAccountInput) {}
}

@CommandHandler(CreateCompanyBankAccountCommand)
export class CreateCompanyBankAccountHandler implements ICommandHandler<
  CreateCompanyBankAccountCommand,
  Result<CompanyBankAccountProps, DomainError>
> {
  constructor(
    @Inject(COMPANY_BANK_ACCOUNTS) private readonly accounts: CompanyBankAccounts,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(
    command: CreateCompanyBankAccountCommand,
  ): Promise<Result<CompanyBankAccountProps, DomainError>> {
    const account = newCompanyBankAccount(this.ids.next(), command.input);
    if (!account.ok) return account;
    if ((await this.accounts.create(account.value)) === 'duplicate') {
      return err(DomainError.conflict('treasury.bank_account_exists', 'Ya existe una cuenta con ese número'));
    }
    return account;
  }
}

export class UpdateCompanyBankAccountCommand {
  constructor(
    readonly id: string,
    readonly change: BankAccountChange,
  ) {}
}

@CommandHandler(UpdateCompanyBankAccountCommand)
export class UpdateCompanyBankAccountHandler implements ICommandHandler<
  UpdateCompanyBankAccountCommand,
  Result<CompanyBankAccountProps, DomainError>
> {
  constructor(@Inject(COMPANY_BANK_ACCOUNTS) private readonly accounts: CompanyBankAccounts) {}

  async execute(
    command: UpdateCompanyBankAccountCommand,
  ): Promise<Result<CompanyBankAccountProps, DomainError>> {
    const current = await this.accounts.findById(command.id);
    if (current === null) {
      return err(DomainError.notFound('treasury.bank_account_not_found', 'La cuenta bancaria no existe'));
    }
    const changed = changeCompanyBankAccount(current, command.change);
    if (!changed.ok) return changed;
    await this.accounts.update(changed.value);
    return changed;
  }
}

// ─── Lotes de pago ───────────────────────────────────────────────────────────

export interface BatchRequest {
  readonly companyBankAccountId: string;
  readonly scheduledDate: IsoDate;
  readonly notes: string | null;
  readonly lines: readonly BatchLineInput[];
}

export class PreparePaymentBatchCommand {
  constructor(
    readonly request: BatchRequest,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(PreparePaymentBatchCommand)
export class PreparePaymentBatchHandler implements ICommandHandler<
  PreparePaymentBatchCommand,
  Result<BatchRef, DomainError>
> {
  constructor(
    @Inject(PAYMENT_BATCH_REPOSITORY) private readonly batches: PaymentBatchRepository,
    @Inject(TREASURY_DIRECTORY) private readonly directory: TreasuryDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: PreparePaymentBatchCommand): Promise<Result<BatchRef, DomainError>> {
    const { request } = command;
    const source = await this.directory.sourceAccount(request.companyBankAccountId);
    if (source === null) {
      return err(DomainError.validation('treasury.invalid_source_account', 'La cuenta de origen no existe'));
    }
    const installmentIds = request.lines.map((line) => line.installmentId);
    const candidates = await this.directory.candidates(installmentIds, source.currency);
    const suppliers = new Set([...candidates.values()].map((candidate) => candidate.supplierId));
    const now = this.clock.now();
    const batch = PaymentBatch.create({
      id: this.ids.next(),
      number: await this.directory.nextBatchNumber(),
      paymentNumbers: await this.directory.nextPaymentNumbers(suppliers.size),
      newId: () => this.ids.next(),
      sourceAccount: source,
      scheduledDate: request.scheduledDate,
      notes: request.notes,
      lines: request.lines,
      candidates,
      preparedBy: command.staff.userId,
      today: limaDate(now),
      now,
    });
    if (!batch.ok) return batch;
    const outcome = await this.batches.create(batch.value);
    if (outcome !== 'saved') return writeError(outcome, 0);
    return ok(refOf(batch.value));
  }
}

export class SubmitPaymentBatchCommand {
  constructor(
    readonly batchId: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Control dual (doc 14 §1.1 y §8.1): quien prepara no aprueba; sin política no hay pago. */
@CommandHandler(SubmitPaymentBatchCommand)
export class SubmitPaymentBatchHandler implements ICommandHandler<
  SubmitPaymentBatchCommand,
  Result<BatchRef, DomainError>
> {
  constructor(
    @Inject(PAYMENT_BATCH_REPOSITORY) private readonly batches: PaymentBatchRepository,
    @Inject(TREASURY_DIRECTORY) private readonly directory: TreasuryDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly commandBus: CommandBus,
  ) {}

  async execute(command: SubmitPaymentBatchCommand): Promise<Result<BatchRef, DomainError>> {
    const batch = await this.batches.findById(command.batchId);
    if (batch === null) return batchNotFound();
    if (batch.version !== command.version) return writeError('version_mismatch', command.version);
    const submitted = batch.submit();
    if (!submitted.ok) return submitted;
    const props = batch.toProps();
    const names = await this.directory.supplierNames(props.payments.map((payment) => payment.supplierId));
    const amount = await this.approvalAmount(props.currency, props.totalCents);
    const total =
      props.currency === 'PEN' ? formatSoles(props.totalCents) : `US$ ${(props.totalCents / 100).toFixed(2)}`;
    const supplierList = props.payments.map((payment) => names.get(payment.supplierId) ?? payment.supplierId);
    const approval: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
      new RequestApprovalCommand({
        documentType: APPROVAL_DOCUMENT_TYPE,
        documentId: props.id,
        documentVersion: props.version,
        title: `Lote de pagos ${props.number} — ${total}`,
        summary: [
          { label: 'Total', value: total },
          { label: 'Pagos', value: String(props.payments.length) },
          {
            label: 'Proveedores',
            value:
              supplierList.slice(0, 5).join(', ') +
              (supplierList.length > 5 ? ` y ${supplierList.length - 5} más` : ''),
          },
          { label: 'Fecha programada', value: props.scheduledDate },
        ],
        ...amount,
        discountPercent: null,
        requestedBy: { userId: command.staff.userId, name: command.staff.name },
      }),
    );
    if (!approval.ok) return approval;
    if (approval.value.status !== 'pending') {
      return err(
        DomainError.conflict(
          'treasury.approval_policy_missing',
          'No hay una política de aprobación de lotes de pago: los pagos siempre necesitan una segunda persona',
        ),
      );
    }
    batch.linkApproval(approval.value.id);
    const outcome = await this.batches.save(batch, command.version, null);
    if (outcome !== 'saved') {
      await this.commandBus.execute(
        new CancelApprovalCommand(approval.value.id, approval.value.version, 'El lote cambió', command.staff),
      );
      return writeError(outcome, command.version);
    }
    return ok(refOf(batch));
  }

  private async approvalAmount(currency: 'PEN' | 'USD', totalCents: number) {
    if (currency === 'PEN') return { amountCents: totalCents, currency: 'PEN' as const };
    const rate = await this.directory.exchangeRate(limaDate(this.clock.now()));
    const micros = rate === null ? null : parseDecimal(rate, 6);
    return micros === null
      ? { amountCents: totalCents, currency: 'USD' as const }
      : { amountCents: toPenCents(totalCents, micros), currency: 'PEN' as const };
  }
}

@EventsHandler(ApprovalRequestClosed)
export class TreasuryApprovalReactor implements IEventHandler<ApprovalRequestClosed> {
  private readonly logger = new Logger(TreasuryApprovalReactor.name);

  constructor(
    @Inject(PAYMENT_BATCH_REPOSITORY) private readonly batches: PaymentBatchRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: ApprovalRequestClosed): Promise<void> {
    if (event.system !== 'erp' || event.automatic || event.documentType !== APPROVAL_DOCUMENT_TYPE) return;
    try {
      const batch = await this.batches.findById(event.documentId);
      if (batch === null) return;
      const expected = batch.version;
      if (batch.approvalClosed(event.requestId, event.outcome, event.comment, this.clock.now())) {
        await this.batches.save(batch, expected, null);
      }
    } catch (error) {
      this.logger.error(`No se pudo aplicar la aprobación ${event.requestId}: ${String(error)}`);
    }
  }
}

export class CancelPaymentBatchCommand {
  constructor(
    readonly batchId: string,
    readonly version: number,
    readonly reason: string,
  ) {}
}

@CommandHandler(CancelPaymentBatchCommand)
export class CancelPaymentBatchHandler implements ICommandHandler<
  CancelPaymentBatchCommand,
  Result<BatchRef, DomainError>
> {
  constructor(
    @Inject(PAYMENT_BATCH_REPOSITORY) private readonly batches: PaymentBatchRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CancelPaymentBatchCommand): Promise<Result<BatchRef, DomainError>> {
    const batch = await this.batches.findById(command.batchId);
    if (batch === null) return batchNotFound();
    if (batch.version !== command.version) return writeError('version_mismatch', command.version);
    const cancelled = batch.cancel(command.reason, this.clock.now());
    if (!cancelled.ok) return cancelled;
    const outcome = await this.batches.save(batch, command.version, null);
    return outcome === 'saved' ? ok(refOf(batch)) : writeError(outcome, command.version);
  }
}

export type PaymentResult =
  | {
      readonly kind: 'sent';
      readonly paymentDate: IsoDate;
      readonly medium: string;
      readonly operationNumber: string | null;
      readonly bankFeeCents: number;
    }
  | { readonly kind: 'failed'; readonly reason: string };

export class RegisterPaymentResultCommand {
  constructor(
    readonly batchId: string,
    readonly paymentId: string,
    readonly version: number,
    readonly result: PaymentResult,
  ) {}
}

/** Lo hecho en la banca por internet: pagado (con número de operación) o fallido. */
@CommandHandler(RegisterPaymentResultCommand)
export class RegisterPaymentResultHandler implements ICommandHandler<
  RegisterPaymentResultCommand,
  Result<BatchRef, DomainError>
> {
  constructor(
    @Inject(PAYMENT_BATCH_REPOSITORY) private readonly batches: PaymentBatchRepository,
    @Inject(TREASURY_DIRECTORY) private readonly directory: TreasuryDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: RegisterPaymentResultCommand): Promise<Result<BatchRef, DomainError>> {
    const batch = await this.batches.findById(command.batchId);
    if (batch === null) return batchNotFound();
    if (batch.version !== command.version) return writeError('version_mismatch', command.version);
    const now = this.clock.now();
    const result = command.result;
    if (result.kind === 'failed') {
      const failed = batch.registerFailure(command.paymentId, result.reason, now);
      if (!failed.ok) return failed;
      return this.save(batch, command.version, null);
    }
    const payment = batch.payment(command.paymentId);
    const currency = batch.toProps().currency;
    const installments = await this.directory.installmentStates(
      payment?.allocations.map((allocation) => allocation.installmentId) ?? [],
    );
    const sent = batch.registerExecution(
      command.paymentId,
      {
        paymentDate: result.paymentDate,
        medium: result.medium,
        operationNumber: result.operationNumber,
        bankFeeCents: result.bankFeeCents,
        exchangeRate: currency === 'USD' ? await this.directory.exchangeRate(result.paymentDate) : null,
      },
      {
        today: limaDate(now),
        installments,
        bancarizationThresholdCents: await this.directory.bancarizationThresholdCents(
          currency,
          result.paymentDate,
        ),
        now,
      },
    );
    if (!sent.ok) return sent;
    return this.save(batch, command.version, command.paymentId);
  }

  private async save(
    batch: PaymentBatch,
    expectedVersion: number,
    sentPaymentId: string | null,
  ): Promise<Result<BatchRef, DomainError>> {
    const outcome = await this.batches.save(batch, expectedVersion, sentPaymentId);
    return outcome === 'saved' ? ok(refOf(batch)) : writeError(outcome, expectedVersion);
  }
}

// ─── Consultas ───────────────────────────────────────────────────────────────

export class ListCompanyBankAccountsQuery {}

@QueryHandler(ListCompanyBankAccountsQuery)
export class ListCompanyBankAccountsHandler implements IQueryHandler<
  ListCompanyBankAccountsQuery,
  BankAccountView[]
> {
  constructor(@Inject(TREASURY_QUERIES) private readonly queries: TreasuryQueries) {}

  execute(): Promise<BankAccountView[]> {
    return this.queries.bankAccounts();
  }
}

export class ListInstallmentsToPayQuery {
  constructor(readonly filter: InstallmentFilter) {}
}

@QueryHandler(ListInstallmentsToPayQuery)
export class ListInstallmentsToPayHandler implements IQueryHandler<
  ListInstallmentsToPayQuery,
  Page<InstallmentToPay>
> {
  constructor(
    @Inject(TREASURY_QUERIES) private readonly queries: TreasuryQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(query: ListInstallmentsToPayQuery): Promise<Page<InstallmentToPay>> {
    return this.queries.installmentsToPay(query.filter, limaDate(this.clock.now()));
  }
}

export class ListPaymentBatchesQuery {
  constructor(readonly filter: BatchFilter) {}
}

@QueryHandler(ListPaymentBatchesQuery)
export class ListPaymentBatchesHandler implements IQueryHandler<ListPaymentBatchesQuery, Page<BatchRow>> {
  constructor(@Inject(TREASURY_QUERIES) private readonly queries: TreasuryQueries) {}

  execute(query: ListPaymentBatchesQuery): Promise<Page<BatchRow>> {
    return this.queries.batches(query.filter);
  }
}

export class GetPaymentBatchQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetPaymentBatchQuery)
export class GetPaymentBatchHandler implements IQueryHandler<
  GetPaymentBatchQuery,
  Result<BatchView, DomainError>
> {
  constructor(@Inject(TREASURY_QUERIES) private readonly queries: TreasuryQueries) {}

  async execute(query: GetPaymentBatchQuery): Promise<Result<BatchView, DomainError>> {
    const batch = await this.queries.batch(query.id);
    return batch === null ? batchNotFound() : ok(batch);
  }
}

export class ListSupplierPaymentsQuery {
  constructor(readonly filter: PaymentFilter) {}
}

@QueryHandler(ListSupplierPaymentsQuery)
export class ListSupplierPaymentsHandler implements IQueryHandler<
  ListSupplierPaymentsQuery,
  Page<PaymentRow>
> {
  constructor(@Inject(TREASURY_QUERIES) private readonly queries: TreasuryQueries) {}

  execute(query: ListSupplierPaymentsQuery): Promise<Page<PaymentRow>> {
    return this.queries.payments(query.filter);
  }
}

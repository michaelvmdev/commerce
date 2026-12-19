import { type CommandBus } from '@nestjs/cqrs';
import { DomainError, err, FixedClock, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  ApprovalRequestClosed,
  type ApprovalRef,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { type CompanyBankAccountProps } from '../domain/company-bank-account';
import {
  type InstallmentCandidate,
  type InstallmentState,
  PaymentBatch,
  type PaymentBatchProps,
  type SourceAccount,
} from '../domain/payment-batch';
import {
  type BatchWriteOutcome,
  type CompanyBankAccounts,
  type PaymentBatchRepository,
  type TreasuryDirectory,
  type TreasuryQueries,
} from './ports';
import {
  CancelPaymentBatchCommand,
  CancelPaymentBatchHandler,
  CreateCompanyBankAccountCommand,
  CreateCompanyBankAccountHandler,
  GetPaymentBatchHandler,
  GetPaymentBatchQuery,
  ListCompanyBankAccountsHandler,
  ListInstallmentsToPayHandler,
  ListInstallmentsToPayQuery,
  ListPaymentBatchesHandler,
  ListPaymentBatchesQuery,
  ListSupplierPaymentsHandler,
  ListSupplierPaymentsQuery,
  PreparePaymentBatchCommand,
  PreparePaymentBatchHandler,
  RegisterPaymentResultCommand,
  RegisterPaymentResultHandler,
  SubmitPaymentBatchCommand,
  SubmitPaymentBatchHandler,
  TreasuryApprovalReactor,
  UpdateCompanyBankAccountCommand,
  UpdateCompanyBankAccountHandler,
} from './treasury-commands';

const NOW = new Date('2026-12-15T15:00:00Z');
const TODAY = '2026-12-15';
const staff: AuthenticatedStaff = {
  userId: 'user-1',
  email: 'tesoreria@example.com',
  name: 'Tomás Tesorería',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:treasury.prepare_payments'],
};

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

class InMemoryBatches implements PaymentBatchRepository {
  readonly rows = new Map<string, PaymentBatchProps>();
  readonly sent: string[] = [];
  nextOutcome: BatchWriteOutcome | null = null;

  async findById(id: string) {
    const props = this.rows.get(id);
    return props === undefined ? null : PaymentBatch.restore(structuredClone(props));
  }
  async create(batch: PaymentBatch) {
    if (this.nextOutcome !== null) return this.take();
    this.rows.set(batch.id, structuredClone(batch.toProps()));
    return 'saved' as const;
  }
  async save(batch: PaymentBatch, expectedVersion: number, sentPaymentId: string | null) {
    if (this.nextOutcome !== null) return this.take();
    if (this.rows.get(batch.id)?.version !== expectedVersion) return 'version_mismatch' as const;
    this.rows.set(batch.id, structuredClone(batch.toProps()));
    if (sentPaymentId !== null) this.sent.push(sentPaymentId);
    return 'saved' as const;
  }
  private take(): BatchWriteOutcome {
    const outcome = this.nextOutcome!;
    this.nextOutcome = null;
    return outcome;
  }
}

class InMemoryAccounts implements CompanyBankAccounts {
  readonly rows = new Map<string, CompanyBankAccountProps>();
  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }
  async create(account: CompanyBankAccountProps) {
    if ([...this.rows.values()].some((row) => row.accountNumber === account.accountNumber))
      return 'duplicate' as const;
    this.rows.set(account.id, account);
    return 'created' as const;
  }
  async update(account: CompanyBankAccountProps) {
    this.rows.set(account.id, account);
  }
}

function candidate(id: string, supplierId: string, balance: number, currency = 'PEN'): InstallmentCandidate {
  return {
    installmentId: id,
    payableId: `p-${id}`,
    invoiceId: `inv-${id}`,
    invoiceNumber: `F001-${id}`,
    invoiceTotalCents: balance,
    supplierId,
    supplierName: supplierId === 's-1' ? 'Textiles SAC' : 'Servicios SRL',
    supplierActive: true,
    currency,
    status: 'open',
    balanceCents: balance,
    reservedCents: 0,
    supplierAccountId: `acc-${supplierId}`,
  };
}

class FakeDirectory implements TreasuryDirectory {
  source: SourceAccount | null = { id: 'src-1', currency: 'PEN', kind: 'current', isActive: true };
  rate: string | null = '3.750000';
  threshold: number | null = 200_000;
  states = new Map<string, InstallmentState>();
  private batchNumber = 0;
  private paymentNumber = 0;
  readonly pool = new Map<string, InstallmentCandidate>([
    ['i-1', candidate('i-1', 's-1', 50_000)],
    ['i-2', candidate('i-2', 's-2', 10_000)],
  ]);

  async sourceAccount() {
    return this.source;
  }
  async candidates(ids: readonly string[], currency: string) {
    return new Map(
      ids.flatMap((id) => {
        const c = this.pool.get(id);
        return c === undefined
          ? []
          : [[id, { ...c, currency: c.currency === 'PEN' ? currency : c.currency }] as const];
      }),
    );
  }
  async installmentStates(ids: readonly string[]) {
    return new Map(
      ids.map((id) => [
        id,
        this.states.get(id) ?? { status: 'open', balanceCents: this.pool.get(id)!.balanceCents },
      ]),
    );
  }
  async supplierNames(ids: readonly string[]) {
    return new Map(ids.map((id) => [id, this.pool.get(id === 's-1' ? 'i-1' : 'i-2')!.supplierName]));
  }
  async nextBatchNumber() {
    this.batchNumber += 1;
    return `LP-${String(this.batchNumber).padStart(6, '0')}`;
  }
  async nextPaymentNumbers(count: number) {
    return Array.from({ length: count }, () => `PG-${String((this.paymentNumber += 1)).padStart(6, '0')}`);
  }
  async bancarizationThresholdCents() {
    return this.threshold;
  }
  async exchangeRate() {
    return this.rate;
  }
}

class FakeBus {
  readonly commands: unknown[] = [];
  approval: Result<ApprovalRef, DomainError> = ok({ id: 'apr-1', status: 'pending', version: 0 });
  async execute(command: unknown): Promise<unknown> {
    this.commands.push(command);
    if (command instanceof RequestApprovalCommand) return this.approval;
    return ok(undefined);
  }
  get bus(): CommandBus {
    return this as unknown as CommandBus;
  }
}

function setup() {
  const batches = new InMemoryBatches();
  const accounts = new InMemoryAccounts();
  const directory = new FakeDirectory();
  const ids = new SequentialIds();
  const clock = new FixedClock(NOW);
  const bus = new FakeBus();
  return {
    batches,
    accounts,
    directory,
    bus,
    prepare: new PreparePaymentBatchHandler(batches, directory, clock, ids),
    submit: new SubmitPaymentBatchHandler(batches, directory, clock, bus.bus),
    cancel: new CancelPaymentBatchHandler(batches, clock),
    result: new RegisterPaymentResultHandler(batches, directory, clock),
    reactor: new TreasuryApprovalReactor(batches, clock),
    createAccount: new CreateCompanyBankAccountHandler(accounts, ids),
    updateAccount: new UpdateCompanyBankAccountHandler(accounts),
  };
}

type Ctx = ReturnType<typeof setup>;

const request = {
  companyBankAccountId: 'src-1',
  scheduledDate: TODAY,
  notes: null,
  lines: [
    { installmentId: 'i-1', amountCents: null },
    { installmentId: 'i-2', amountCents: null },
  ],
};

async function prepared(ctx: Ctx) {
  const result = await ctx.prepare.execute(new PreparePaymentBatchCommand(request, staff));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const closed = (
  id: string,
  outcome: 'approved' | 'rejected' | 'cancelled',
  overrides: Partial<{ automatic: boolean; documentType: string }> = {},
) =>
  new ApprovalRequestClosed(
    'apr-1',
    'erp',
    overrides.documentType ?? 'payment_batch',
    id,
    1,
    outcome,
    overrides.automatic ?? false,
    { userId: 'boss', name: 'Gerente' },
    outcome === 'rejected' ? 'Sin caja' : null,
  );

async function approvedBatch(ctx: Ctx) {
  const ref = await prepared(ctx);
  await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 0, staff));
  await ctx.reactor.handle(closed(ref.id, 'approved'));
  return ctx.batches.rows.get(ref.id)!;
}

describe('preparar lotes de pago', () => {
  it('arma el lote con un pago por proveedor', async () => {
    const ctx = setup();
    const ref = await prepared(ctx);
    expect(ref).toMatchObject({ number: 'LP-000001', status: 'draft', totalCents: 60_000, version: 0 });
    expect(ctx.batches.rows.get(ref.id)?.payments.map((p) => p.number)).toEqual(['PG-000001', 'PG-000002']);
  });

  it('rechaza una cuenta de origen inexistente o una cuota tomada', async () => {
    const ctx = setup();
    ctx.directory.source = null;
    const missing = await ctx.prepare.execute(new PreparePaymentBatchCommand(request, staff));
    expect(missing).toMatchObject({ error: { code: 'treasury.invalid_source_account' } });

    const raced = setup();
    raced.batches.nextOutcome = 'installment_changed';
    const result = await raced.prepare.execute(new PreparePaymentBatchCommand(request, staff));
    expect(result).toMatchObject({ error: { code: 'treasury.installment_changed' } });

    const bad = setup();
    const invalid = await bad.prepare.execute(
      new PreparePaymentBatchCommand(
        { ...request, lines: [{ installmentId: 'x', amountCents: null }] },
        staff,
      ),
    );
    expect(invalid).toMatchObject({ error: { code: 'treasury.installment_not_found' } });
  });
});

describe('aprobación del lote (control dual)', () => {
  it('pide la aprobación con el resumen y la aplica al cerrarse', async () => {
    const ctx = setup();
    const ref = await prepared(ctx);
    const submitted = await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 0, staff));
    expect(submitted).toMatchObject({ ok: true, value: { status: 'pending_approval', version: 1 } });
    const command = ctx.bus.commands[0] as RequestApprovalCommand;
    expect(command.input).toMatchObject({
      documentType: 'payment_batch',
      title: 'Lote de pagos LP-000001 — S/ 600.00',
      amountCents: 60_000,
      currency: 'PEN',
      requestedBy: { userId: 'user-1' },
    });
    expect(command.input.summary).toContainEqual({
      label: 'Proveedores',
      value: 'Textiles SAC, Servicios SRL',
    });

    await ctx.reactor.handle(closed(ref.id, 'approved', { automatic: true }));
    await ctx.reactor.handle(closed(ref.id, 'approved', { documentType: 'supplier_invoice' }));
    await ctx.reactor.handle(closed('otro', 'approved'));
    expect(ctx.batches.rows.get(ref.id)?.status).toBe('pending_approval');
    await ctx.reactor.handle(closed(ref.id, 'rejected'));
    expect(ctx.batches.rows.get(ref.id)).toMatchObject({
      status: 'draft',
      statusReason: 'Rechazado: Sin caja',
    });
  });

  it('exige una política: sin ella no hay segunda persona', async () => {
    const ctx = setup();
    ctx.bus.approval = ok({ id: 'apr-1', status: 'approved', version: 0 });
    const ref = await prepared(ctx);
    const result = await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 0, staff));
    expect(result).toMatchObject({ error: { code: 'treasury.approval_policy_missing' } });
    expect(ctx.batches.rows.get(ref.id)?.status).toBe('draft');
  });

  it('convierte a soles un lote en dólares y propaga errores', async () => {
    const ctx = setup();
    ctx.directory.source = { id: 'src-2', currency: 'USD', kind: 'savings', isActive: true };
    const ref = await prepared(ctx);
    await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 0, staff));
    expect((ctx.bus.commands[0] as RequestApprovalCommand).input).toMatchObject({
      title: 'Lote de pagos LP-000001 — US$ 600.00',
      amountCents: 225_000,
      currency: 'PEN',
    });

    const noRate = setup();
    noRate.directory.source = { id: 'src-2', currency: 'USD', kind: 'savings', isActive: true };
    noRate.directory.rate = null;
    noRate.bus.approval = err(DomainError.conflict('approvals.already_pending', 'Ya hay una'));
    const other = await prepared(noRate);
    const failed = await noRate.submit.execute(new SubmitPaymentBatchCommand(other.id, 0, staff));
    expect(failed).toMatchObject({ error: { code: 'approvals.already_pending' } });
    expect((noRate.bus.commands[0] as RequestApprovalCommand).input).toMatchObject({
      currency: 'USD',
      amountCents: 60_000,
    });
  });

  it('retira la solicitud si el lote cambió al guardarlo', async () => {
    const ctx = setup();
    const ref = await prepared(ctx);
    ctx.batches.nextOutcome = 'version_mismatch';
    const result = await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 0, staff));
    expect(result).toMatchObject({ error: { code: 'treasury.version_mismatch' } });
    expect(ctx.bus.commands[1]).toBeInstanceOf(CancelApprovalCommand);
  });

  it('valida existencia, versión y estado', async () => {
    const ctx = setup();
    expect(await ctx.submit.execute(new SubmitPaymentBatchCommand('x', 0, staff))).toMatchObject({
      error: { code: 'treasury.batch_not_found' },
    });
    const ref = await prepared(ctx);
    expect(await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 3, staff))).toMatchObject({
      error: { code: 'treasury.version_mismatch' },
    });
    await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 0, staff));
    expect(await ctx.submit.execute(new SubmitPaymentBatchCommand(ref.id, 1, staff))).toMatchObject({
      error: { code: 'treasury.invalid_batch_status' },
    });
  });

  it('el reactor no cae si falla la BD', async () => {
    const ctx = setup();
    ctx.batches.findById = async () => {
      throw new Error('BD caída');
    };
    await expect(ctx.reactor.handle(closed('b', 'approved'))).resolves.toBeUndefined();
    const empty = setup();
    await expect(empty.reactor.handle(closed('nope', 'approved'))).resolves.toBeUndefined();
  });
});

describe('ejecución y anulación', () => {
  it('registra el pago hecho y el fallido', async () => {
    const ctx = setup();
    const batch = await approvedBatch(ctx);
    const [first, second] = batch.payments;
    const sent = await ctx.result.execute(
      new RegisterPaymentResultCommand(batch.id, first!.id, 2, {
        kind: 'sent',
        paymentDate: TODAY,
        medium: 'transfer',
        operationNumber: '00123',
        bankFeeCents: 0,
      }),
    );
    expect(sent).toMatchObject({ ok: true, value: { status: 'executing', version: 3 } });
    expect(ctx.batches.sent).toEqual([first!.id]);
    const failed = await ctx.result.execute(
      new RegisterPaymentResultCommand(batch.id, second!.id, 3, { kind: 'failed', reason: 'CCI errado' }),
    );
    expect(failed).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(ctx.batches.sent).toEqual([first!.id]);
  });

  it('guarda el tipo de cambio en dólares y valida la ejecución', async () => {
    const ctx = setup();
    ctx.directory.source = { id: 'src-2', currency: 'USD', kind: 'savings', isActive: true };
    const batch = await approvedBatch(ctx);
    const id = batch.payments[0]!.id;
    ctx.directory.states.set('i-1', { status: 'on_hold', balanceCents: 50_000 });
    const held = await ctx.result.execute(
      new RegisterPaymentResultCommand(batch.id, id, 2, {
        kind: 'sent',
        paymentDate: TODAY,
        medium: 'transfer',
        operationNumber: '1',
        bankFeeCents: 0,
      }),
    );
    expect(held).toMatchObject({ error: { code: 'treasury.installment_not_payable' } });
    ctx.directory.states.clear();
    await ctx.result.execute(
      new RegisterPaymentResultCommand(batch.id, id, 2, {
        kind: 'sent',
        paymentDate: TODAY,
        medium: 'transfer',
        operationNumber: '1',
        bankFeeCents: 0,
      }),
    );
    expect(ctx.batches.rows.get(batch.id)?.payments[0]?.exchangeRate).toBe('3.750000');
  });

  it('informa un pago que tomó otra cuota, un lote inexistente o un fallo inválido', async () => {
    const ctx = setup();
    const batch = await approvedBatch(ctx);
    ctx.batches.nextOutcome = 'installment_changed';
    const raced = await ctx.result.execute(
      new RegisterPaymentResultCommand(batch.id, batch.payments[0]!.id, 2, {
        kind: 'sent',
        paymentDate: TODAY,
        medium: 'deposit',
        operationNumber: '9',
        bankFeeCents: 0,
      }),
    );
    expect(raced).toMatchObject({ error: { code: 'treasury.installment_changed' } });
    expect(
      await ctx.result.execute(
        new RegisterPaymentResultCommand('x', 'p', 0, { kind: 'failed', reason: 'No' }),
      ),
    ).toMatchObject({ error: { code: 'treasury.batch_not_found' } });
    expect(
      await ctx.result.execute(
        new RegisterPaymentResultCommand(batch.id, 'p', 9, { kind: 'failed', reason: 'xxx' }),
      ),
    ).toMatchObject({ error: { code: 'treasury.version_mismatch' } });
    expect(
      await ctx.result.execute(
        new RegisterPaymentResultCommand(batch.id, batch.payments[0]!.id, 2, { kind: 'failed', reason: 'x' }),
      ),
    ).toMatchObject({ error: { code: 'treasury.invalid_reason' } });
    expect(
      await ctx.result.execute(
        new RegisterPaymentResultCommand(batch.id, 'nope', 2, {
          kind: 'sent',
          paymentDate: TODAY,
          medium: 'transfer',
          operationNumber: '1',
          bankFeeCents: 0,
        }),
      ),
    ).toMatchObject({ error: { code: 'treasury.payment_not_found' } });
  });

  it('anula un lote con motivo', async () => {
    const ctx = setup();
    const ref = await prepared(ctx);
    expect(await ctx.cancel.execute(new CancelPaymentBatchCommand('x', 0, 'Motivo'))).toMatchObject({
      error: { code: 'treasury.batch_not_found' },
    });
    expect(await ctx.cancel.execute(new CancelPaymentBatchCommand(ref.id, 5, 'Motivo'))).toMatchObject({
      error: { code: 'treasury.version_mismatch' },
    });
    expect(await ctx.cancel.execute(new CancelPaymentBatchCommand(ref.id, 0, 'x'))).toMatchObject({
      error: { code: 'treasury.invalid_reason' },
    });
    const cancelled = await ctx.cancel.execute(new CancelPaymentBatchCommand(ref.id, 0, 'Se paga después'));
    expect(cancelled).toMatchObject({ ok: true, value: { status: 'cancelled', version: 1 } });
  });
});

describe('cuentas bancarias de la empresa', () => {
  const input = {
    bankName: 'BCP',
    kind: 'current',
    currency: 'PEN',
    accountNumber: '193-1234567-0-12',
    cci: null,
    accountingAccount: null,
  };

  it('crea, rechaza duplicados y edita', async () => {
    const ctx = setup();
    const created = await ctx.createAccount.execute(new CreateCompanyBankAccountCommand(input));
    expect(created).toMatchObject({ ok: true, value: { bankName: 'BCP', isActive: true } });
    expect(await ctx.createAccount.execute(new CreateCompanyBankAccountCommand(input))).toMatchObject({
      error: { code: 'treasury.bank_account_exists' },
    });
    expect(
      await ctx.createAccount.execute(new CreateCompanyBankAccountCommand({ ...input, kind: 'x' })),
    ).toMatchObject({
      error: { code: 'treasury.invalid_account_kind' },
    });
    if (!created.ok) return;
    const change = { bankName: 'BCP', cci: null, accountingAccount: '1041', isActive: false };
    expect(
      await ctx.updateAccount.execute(new UpdateCompanyBankAccountCommand(created.value.id, change)),
    ).toMatchObject({
      ok: true,
      value: { accountingAccount: '1041', isActive: false },
    });
    expect(await ctx.updateAccount.execute(new UpdateCompanyBankAccountCommand('x', change))).toMatchObject({
      error: { code: 'treasury.bank_account_not_found' },
    });
    expect(
      await ctx.updateAccount.execute(
        new UpdateCompanyBankAccountCommand(created.value.id, { ...change, cci: '1' }),
      ),
    ).toMatchObject({ error: { code: 'treasury.invalid_cci' } });
  });
});

describe('consultas', () => {
  it('delegan en el read model', async () => {
    const page = { items: [], total: 0 };
    const queries: TreasuryQueries = {
      bankAccounts: async () => [],
      installmentsToPay: async (_filter, today) => ({ items: [], total: today === TODAY ? 1 : 0 }),
      batches: async () => page,
      batch: async (id) => (id === 'b-1' ? ({ id } as never) : null),
      payments: async () => page,
    };
    const clock = new FixedClock(NOW);
    expect(await new ListCompanyBankAccountsHandler(queries).execute()).toEqual([]);
    expect(
      await new ListInstallmentsToPayHandler(queries, clock).execute(
        new ListInstallmentsToPayQuery({
          currency: null,
          supplierId: null,
          dueTo: null,
          page: 1,
          pageSize: 20,
        }),
      ),
    ).toMatchObject({ total: 1 });
    expect(
      await new ListPaymentBatchesHandler(queries).execute(
        new ListPaymentBatchesQuery({ status: null, page: 1, pageSize: 20 }),
      ),
    ).toBe(page);
    expect(await new GetPaymentBatchHandler(queries).execute(new GetPaymentBatchQuery('b-1'))).toMatchObject({
      ok: true,
    });
    expect(await new GetPaymentBatchHandler(queries).execute(new GetPaymentBatchQuery('x'))).toMatchObject({
      error: { code: 'treasury.batch_not_found' },
    });
    expect(
      await new ListSupplierPaymentsHandler(queries).execute(
        new ListSupplierPaymentsQuery({
          supplierId: null,
          status: null,
          from: null,
          to: null,
          page: 1,
          pageSize: 20,
        }),
      ),
    ).toBe(page);
  });
});

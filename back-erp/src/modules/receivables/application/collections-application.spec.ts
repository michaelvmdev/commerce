import { type CommandBus } from '@nestjs/cqrs';
import { DomainError, err, FixedClock, ok, type Result, unwrap } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type EmailMessage, type EmailSender } from '../../../shared/application/email';
import { SetCollectionsHoldCommand } from '../../sales/application/b2b-commands';
import {
  type Allocation,
  type CustomerReceipt,
  dunningKey,
  type DunningStep,
  type OpenInstallment,
} from '../domain/customer-collections';
import {
  ApplyCustomerReceiptCommand,
  ApplyCustomerReceiptHandler,
  GetCustomerAgingHandler,
  GetCustomerReceiptHandler,
  GetCustomerReceiptQuery,
  GetCustomerReceivableHandler,
  GetCustomerReceivableQuery,
  ListCustomerReceiptsHandler,
  ListCustomerReceiptsQuery,
  ListCustomerReceivablesHandler,
  ListCustomerReceivablesQuery,
  RecordCollectionActionCommand,
  RecordCollectionActionHandler,
  RegisterCustomerReceiptCommand,
  RegisterCustomerReceiptHandler,
  RunDunningHandler,
} from './collections-commands';
import {
  type AppliedReceipt,
  type CollectionsReadModel,
  type CustomerCollections,
  type CustomerReceivableDetail,
  type DunningTarget,
  type ReceiptDetail,
} from './collections-ports';

const NOW = new Date('2027-02-10T15:00:00.000Z');
const CUSTOMER = '0193a1b2-c3d4-7e5f-8a6b-0000000000c1';
const STAFF: AuthenticatedStaff = {
  userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000u1',
  email: 'tesoreria@example.com',
  name: 'Tere Tesorería',
  amr: ['pwd'],
  pending: [],
  permissions: [],
};

const STEPS: DunningStep[] = [
  { id: 's0', offsetDays: 0, action: 'notice', channel: 'email', blocksCredit: false },
  { id: 's15', offsetDays: 15, action: 'block_credit', channel: 'email', blocksCredit: true },
];

class FakeCollections implements CustomerCollections {
  receipts = new Map<string, CustomerReceipt>();
  open: OpenInstallment[] = [];
  createResult: Result<void, DomainError> = ok(undefined);
  overdue = false;
  receivable: { customerId: string; balanceCents: number } | null = {
    customerId: CUSTOMER,
    balanceCents: 50_000,
  };
  actions: unknown[] = [];
  steps: DunningStep[] = STEPS;
  targets: DunningTarget[] = [];
  done = new Set<string>();
  dunning: string[] = [];
  onHold: string[] = [];
  counter = 0;

  async nextReceiptNumber(): Promise<string> {
    this.counter += 1;
    return `COB-${String(this.counter).padStart(6, '0')}`;
  }
  async createReceipt(receipt: CustomerReceipt): Promise<Result<void, DomainError>> {
    if (this.createResult.ok) this.receipts.set(receipt.id, receipt);
    return this.createResult;
  }
  async findReceipt(id: string): Promise<CustomerReceipt | null> {
    return this.receipts.get(id) ?? null;
  }
  async applyReceipt(
    input: Parameters<CustomerCollections['applyReceipt']>[0],
  ): Promise<Result<AppliedReceipt, DomainError>> {
    const receipt = this.receipts.get(input.receiptId)!;
    if (input.customerId !== null) {
      const identified = receipt.identify(input.customerId);
      if (!identified.ok) return identified;
    }
    const allocations = input.plan(receipt, this.open);
    if (!allocations.ok) return allocations;
    const applied = receipt.apply(allocations.value);
    if (!applied.ok) return applied;
    return ok({
      receipt: receipt.snapshot(),
      status: receipt.status,
      allocations: allocations.value as Allocation[],
    });
  }
  async hasDebtOverdueBy(): Promise<boolean> {
    return this.overdue;
  }
  async customerReceivable() {
    return this.receivable;
  }
  async recordAction(input: unknown): Promise<void> {
    this.actions.push(input);
  }
  async dunningSteps(): Promise<DunningStep[]> {
    return this.steps;
  }
  async dunningTargets(): Promise<DunningTarget[]> {
    return this.targets;
  }
  async doneDunning(): Promise<Set<string>> {
    return this.done;
  }
  async recordDunning(input: { receivableId: string; step: DunningStep; result: string }): Promise<boolean> {
    const key = dunningKey(input.receivableId, input.step.id);
    if (this.done.has(key)) return false;
    this.done.add(key);
    this.dunning.push(input.result);
    return true;
  }
  async customersOnHold(): Promise<string[]> {
    return this.onHold;
  }
}

function setup() {
  const collections = new FakeCollections();
  const threshold = { cents: 200_000 as number | null, penCents: async () => threshold.cents };
  const holds: SetCollectionsHoldCommand[] = [];
  const holdResult = { value: ok({ changed: true }) as Result<{ changed: boolean }, DomainError> };
  const commandBus = {
    execute: async (command: SetCollectionsHoldCommand) => {
      holds.push(command);
      return holdResult.value;
    },
  } as unknown as CommandBus;
  const clock = new FixedClock(NOW);
  let n = 0;
  const ids = { next: () => `00000000-0000-7000-8000-${String(++n).padStart(12, '0')}` };
  return { collections, threshold, holds, holdResult, commandBus, clock, ids };
}

const receiptInput = (
  overrides: Partial<ConstructorParameters<typeof RegisterCustomerReceiptCommand>[0]> = {},
) => ({
  customerId: null,
  companyBankAccountId: null,
  medium: 'transfer',
  operationNumber: 'OP-1',
  receiptDate: '2027-02-09',
  amountCents: 60_000,
  notes: null,
  ...overrides,
});

const installment = (
  id: string,
  dueDate: string,
  balanceCents: number,
  invoiceTotalCents = balanceCents,
) => ({
  installmentId: id,
  receivableId: `rec-${id}`,
  invoiceNumber: `F002-${id}`,
  installmentNumber: 1,
  dueDate,
  balanceCents,
  invoiceTotalCents,
});

describe('cobros de clientes B2B', () => {
  it('registra con número de la secuencia; valida el dominio, la bancarización y el adaptador', async () => {
    const { collections, threshold, clock, ids } = setup();
    const handler = new RegisterCustomerReceiptHandler(collections, threshold, clock, ids);
    expect(unwrap(await handler.execute(new RegisterCustomerReceiptCommand(receiptInput(), STAFF)))).toEqual({
      id: '00000000-0000-7000-8000-000000000001',
      number: 'COB-000001',
      status: 'unidentified',
      version: 0,
    });
    const invalid = await handler.execute(
      new RegisterCustomerReceiptCommand(receiptInput({ amountCents: 0 }), STAFF),
    );
    expect(!invalid.ok && invalid.error.code).toBe('receivables.invalid_amount');
    const cash = await handler.execute(
      new RegisterCustomerReceiptCommand(receiptInput({ medium: 'cash', amountCents: 250_000 }), STAFF),
    );
    expect(!cash.ok && cash.error.code).toBe('receivables.bancarizacion_required');
    threshold.cents = 300_000;
    collections.createResult = err(DomainError.validation('receivables.customer_not_found', 'No'));
    const rejected = await handler.execute(
      new RegisterCustomerReceiptCommand(receiptInput({ customerId: CUSTOMER }), STAFF),
    );
    expect(!rejected.ok && rejected.error.code).toBe('receivables.customer_not_found');
  });

  it('identifica y aplica a la más antigua; libera el crédito si ya no debe en el tramo que bloquea', async () => {
    const { collections, threshold, holds, commandBus, clock, ids } = setup();
    const register = new RegisterCustomerReceiptHandler(collections, threshold, clock, ids);
    const ref = unwrap(await register.execute(new RegisterCustomerReceiptCommand(receiptInput(), STAFF)));
    collections.open = [installment('b', '2027-02-01', 40_000), installment('a', '2027-01-15', 30_000)];
    const handler = new ApplyCustomerReceiptHandler(collections, threshold, commandBus, clock);
    const missing = await handler.execute(new ApplyCustomerReceiptCommand('nope', 0, null, null));
    expect(!missing.ok && missing.error.code).toBe('receivables.receipt_not_found');
    const stale = await handler.execute(new ApplyCustomerReceiptCommand(ref.id, 3, CUSTOMER, null));
    expect(!stale.ok && stale.error.code).toBe('receivables.version_mismatch');
    const applied = unwrap(await handler.execute(new ApplyCustomerReceiptCommand(ref.id, 0, CUSTOMER, null)));
    expect(applied).toMatchObject({
      status: 'applied',
      appliedCents: 60_000,
      availableCents: 0,
      creditReleased: true,
      allocations: [
        { installmentId: 'a', amountCents: 30_000 },
        { installmentId: 'b', amountCents: 30_000 },
      ],
    });
    expect(holds).toEqual([new SetCollectionsHoldCommand(CUSTOMER, false)]);
  });

  it('no libera si sigue debiendo, no aplica nada sin cuotas y revisa la bancarización por factura', async () => {
    const { collections, threshold, holds, holdResult, commandBus, clock, ids } = setup();
    const register = new RegisterCustomerReceiptHandler(collections, threshold, clock, ids);
    const handler = new ApplyCustomerReceiptHandler(collections, threshold, commandBus, clock);
    const first = unwrap(
      await register.execute(
        new RegisterCustomerReceiptCommand(receiptInput({ customerId: CUSTOMER }), STAFF),
      ),
    );
    collections.open = [installment('a', '2027-01-15', 10_000)];
    collections.overdue = true;
    const partial = unwrap(await handler.execute(new ApplyCustomerReceiptCommand(first.id, 0, null, null)));
    expect(partial).toMatchObject({
      status: 'partially_applied',
      availableCents: 50_000,
      creditReleased: false,
    });
    expect(holds).toEqual([]);

    collections.overdue = false;
    collections.steps = [];
    holdResult.value = err(DomainError.notFound('sales.customer_not_found', 'No'));
    collections.open = [installment('c', '2027-03-01', 5_000)];
    const notReleased = unwrap(
      await handler.execute(new ApplyCustomerReceiptCommand(first.id, 1, null, null)),
    );
    expect(notReleased.creditReleased).toBe(false);
    expect(holds).toHaveLength(1);

    collections.open = [];
    const nothing = unwrap(await handler.execute(new ApplyCustomerReceiptCommand(first.id, 2, null, null)));
    expect(nothing).toMatchObject({ allocations: [], creditReleased: false });

    const cash = unwrap(
      await register.execute(
        new RegisterCustomerReceiptCommand(
          receiptInput({ customerId: CUSTOMER, medium: 'cash', amountCents: 1_000 }),
          STAFF,
        ),
      ),
    );
    collections.open = [installment('d', '2027-01-15', 1_000, 500_000)];
    const blocked = await handler.execute(new ApplyCustomerReceiptCommand(cash.id, 0, null, null));
    expect(!blocked.ok && blocked.error.code).toBe('receivables.bancarizacion_required');
    const wrong = await handler.execute(
      new ApplyCustomerReceiptCommand(cash.id, 0, null, [{ installmentId: 'x', amountCents: 1 }]),
    );
    expect(!wrong.ok && wrong.error.code).toBe('receivables.installment_not_open');
  });
});

describe('gestiones y cobranza', () => {
  it('registra la gestión de una cuenta del cliente', async () => {
    const { collections, clock, ids } = setup();
    const handler = new RecordCollectionActionHandler(collections, clock, ids);
    const input = {
      action: 'call',
      contactName: null,
      result: 'Pagará el lunes',
      promiseDate: null,
      promiseAmountCents: null,
    };
    expect(
      unwrap(await handler.execute(new RecordCollectionActionCommand('rec', input, STAFF))).id,
    ).toBeDefined();
    expect(collections.actions).toHaveLength(1);
    const invalid = await handler.execute(
      new RecordCollectionActionCommand('rec', { ...input, action: 'sms' }, STAFF),
    );
    expect(!invalid.ok && invalid.error.code).toBe('receivables.invalid_collection_action');
    collections.receivable = null;
    const missing = await handler.execute(new RecordCollectionActionCommand('rec', input, STAFF));
    expect(!missing.ok && missing.error.code).toBe('receivables.receivable_not_found');
  });

  it('el Cron manda el correo del tramo, registra sin correo, retiene y libera', async () => {
    const { collections, holds, commandBus, clock, ids } = setup();
    const sent: EmailMessage[] = [];
    const email: EmailSender = {
      provider: 'test',
      send: async (message) => {
        if (message.to === 'caido@example.com') throw new Error('Resend caído');
        sent.push(message);
        return { messageId: 'm' };
      },
    };
    const target = (
      receivableId: string,
      customerId: string,
      oldestDueDate: string,
      mail: string | null,
    ): DunningTarget => ({
      receivableId,
      customerId,
      oldestDueDate,
      invoiceNumber: `F002-${receivableId}`,
      customerName: 'Andina SAC',
      email: mail,
      balanceCents: 10_000,
    });
    collections.targets = [
      target('1', 'c1', '2027-02-10', 'pagos@andina.pe'),
      target('2', 'c2', '2027-01-20', null),
      target('3', 'c3', '2027-02-10', 'caido@example.com'),
    ];
    collections.onHold = ['c2', 'c9'];
    const handler = new RunDunningHandler(collections, email, commandBus, clock, ids);
    expect(await handler.execute()).toEqual({
      date: '2027-02-10',
      actions: 2,
      emailed: 1,
      withoutEmail: 1,
      failed: 1,
      held: 1,
      released: 1,
    });
    expect(sent.map((m) => [m.subject, m.idempotencyKey])).toEqual([
      ['Hoy vence la factura F002-1', 'dunning:1:s0'],
    ]);
    expect(collections.dunning[1]).toContain('Sin correo del cliente');
    expect(holds).toEqual([
      new SetCollectionsHoldCommand('c2', true),
      new SetCollectionsHoldCommand('c9', false),
    ]);

    collections.done.add(dunningKey('3', 's0'));
    collections.targets = [target('1', 'c1', '2027-02-10', 'pagos@andina.pe')];
    collections.onHold = [];
    const again = await handler.execute();
    expect(again).toMatchObject({ actions: 0, emailed: 0, held: 0, released: 0 });
  });

  it('cuando el registro ya existía (carrera), no cuenta la gestión', async () => {
    const { collections, commandBus, clock, ids } = setup();
    collections.targets = [
      {
        receivableId: '1',
        customerId: 'c1',
        oldestDueDate: '2027-02-10',
        invoiceNumber: 'F002-1',
        customerName: 'Andina',
        email: 'a@b.pe',
        balanceCents: 1,
      },
    ];
    collections.recordDunning = async () => false;
    const email: EmailSender = { provider: 't', send: async () => ({ messageId: null }) };
    const report = await new RunDunningHandler(collections, email, commandBus, clock, ids).execute();
    expect(report.actions).toBe(0);
  });
});

describe('consultas', () => {
  it('pasan el filtro con la fecha de Lima y responden 404 si no existe', async () => {
    const clock = new FixedClock(NOW);
    const calls: unknown[] = [];
    const read: CollectionsReadModel = {
      listReceivables: async (filter) => {
        calls.push(filter);
        return { items: [], total: 0, page: 1, pageSize: 20 };
      },
      getReceivable: async (id) => (id === 'x' ? ({ id } as unknown as CustomerReceivableDetail) : null),
      aging: async (today) => ({
        date: today,
        customers: [],
        totals: { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0, totalCents: 0 },
      }),
      listReceipts: async () => ({ items: [], total: 0, page: 1, pageSize: 20 }),
      getReceipt: async (id) => (id === 'x' ? ({ id } as unknown as ReceiptDetail) : null),
    };
    const filter = { q: null, status: null, customerId: null, overdue: false, page: 1, pageSize: 20 };
    await new ListCustomerReceivablesHandler(read, clock).execute(new ListCustomerReceivablesQuery(filter));
    expect(calls).toEqual([{ ...filter, today: '2027-02-10' }]);
    const receivables = new GetCustomerReceivableHandler(read, clock);
    expect(unwrap(await receivables.execute(new GetCustomerReceivableQuery('x'))).id).toBe('x');
    const missing = await receivables.execute(new GetCustomerReceivableQuery('y'));
    expect(!missing.ok && missing.error.code).toBe('receivables.receivable_not_found');
    expect((await new GetCustomerAgingHandler(read, clock).execute()).date).toBe('2027-02-10');
    const receiptFilter = { q: null, status: null, customerId: null, page: 1, pageSize: 20 };
    expect(
      (await new ListCustomerReceiptsHandler(read).execute(new ListCustomerReceiptsQuery(receiptFilter)))
        .total,
    ).toBe(0);
    const receipts = new GetCustomerReceiptHandler(read);
    expect(unwrap(await receipts.execute(new GetCustomerReceiptQuery('x'))).id).toBe('x');
    const noReceipt = await receipts.execute(new GetCustomerReceiptQuery('y'));
    expect(!noReceipt.ok && noReceipt.error.code).toBe('receivables.receipt_not_found');
  });
});

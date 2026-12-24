import { type CommandBus } from '@nestjs/cqrs';
import {
  ConcurrencyConflictError,
  DomainError,
  err,
  FixedClock,
  type IdGenerator,
  ok,
  unwrap,
} from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  ApprovalRequestClosed,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import {
  AllocateOrderStockCommand,
  ReleaseOrderStockCommand,
} from '../../inventory/application/reservation-commands';
import { type AllocationOutcome } from '../../inventory/domain/repositories';
import { B2bCustomer } from '../domain/b2b-customer';
import { type PricedVariant, Quote } from '../domain/quote';
import { type SalesOrderRepository } from '../domain/repositories';
import { type SalesChannel, type SalesOrder } from '../domain/sales-order';
import {
  AcceptQuoteCommand,
  AcceptQuoteHandler,
  CancelB2bOrderCommand,
  CancelB2bOrderHandler,
  CreateB2bCustomerCommand,
  CreateB2bCustomerHandler,
  CreateQuoteCommand,
  CreateQuoteHandler,
  ExpireQuotesHandler,
  RejectQuoteCommand,
  RejectQuoteHandler,
  RequestCustomerCreditCommand,
  RequestCustomerCreditHandler,
  SalesApprovalReactor,
  SetB2bCustomerBlockedCommand,
  SetB2bCustomerBlockedHandler,
  SetCollectionsHoldCommand,
  SetCollectionsHoldHandler,
  type ShipToInput,
  SubmitQuoteCommand,
  SubmitQuoteHandler,
  SuspendCustomerCreditCommand,
  SuspendCustomerCreditHandler,
  UpdateB2bCustomerCommand,
  UpdateB2bCustomerHandler,
  UpdateQuoteCommand,
  UpdateQuoteHandler,
} from './b2b-commands';
import {
  type B2bCustomerRepository,
  type B2bDirectory,
  type B2bReadModel,
  type CreditFacts,
  type CreditLedger,
  type QuoteConversion,
  type QuoteRepository,
} from './b2b-ports';
import { GetB2bCustomerHandler, GetB2bCustomerQuery, GetQuoteHandler, GetQuoteQuery } from './b2b-queries';

const NOW = new Date('2027-01-04T15:00:00.000Z');
const RUC = '20100070970';
const POLO = '0193a1b2-c3d4-7e5f-8a6b-0000000000c1';
const REP = '0193a1b2-c3d4-7e5f-8a6b-0000000000d1';
const LIST = '0193a1b2-c3d4-7e5f-8a6b-0000000000e1';
const STAFF: AuthenticatedStaff = {
  userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000f1',
  email: 'ventas@example.com',
  name: 'Vera Ventas',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:sales.write'],
};
const SHIP_TO: ShipToInput = {
  recipientName: 'Almacén Andina',
  phone: '987654321',
  ubigeoCode: '150131',
  addressLine1: 'Av. Industrial 450',
  addressLine2: null,
  reference: '  ',
};

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

class FakeCustomers implements B2bCustomerRepository {
  readonly stored = new Map<string, B2bCustomer>();
  existing: 'none' | 'b2c' | 'b2b' = 'none';
  conflict = false;
  async findById(id: string) {
    const found = this.stored.get(id);
    return found === undefined ? null : B2bCustomer.restore(found.snapshot());
  }
  async create(customer: B2bCustomer) {
    if (this.existing === 'b2b') return { outcome: 'exists' as const, id: 'old', version: 3 };
    if (this.existing === 'b2c') {
      this.stored.set('old', B2bCustomer.restore({ ...customer.snapshot(), id: 'old', version: 1 }));
      return { outcome: 'upgraded' as const, id: 'old', version: 1 };
    }
    this.stored.set(customer.id, customer);
    return { outcome: 'created' as const, id: customer.id, version: 0 };
  }
  async save(customer: B2bCustomer, expectedVersion: number) {
    const current = this.stored.get(customer.id);
    if (this.conflict || current?.version !== expectedVersion) return false;
    this.stored.set(customer.id, customer);
    return true;
  }
}

class FakeQuotes implements QuoteRepository {
  readonly stored = new Map<string, Quote>();
  conflict = false;
  private n = 0;
  async findById(id: string) {
    const found = this.stored.get(id);
    return found === undefined ? null : Quote.restore(found.snapshot());
  }
  async nextNumber() {
    this.n += 1;
    return `COT-${String(this.n).padStart(6, '0')}`;
  }
  async create(quote: Quote) {
    this.stored.set(quote.id, quote);
  }
  async save(quote: Quote, expectedVersion: number) {
    if (this.conflict || this.stored.get(quote.id)?.version !== expectedVersion) return false;
    this.stored.set(quote.id, quote);
    return true;
  }
  async expireDue() {
    return 2;
  }
}

class FakeDirectory implements B2bDirectory {
  igv: number | null = 1800;
  listActive = true;
  userActive = true;
  variant: PricedVariant = {
    variantId: POLO,
    sku: 'POLO-M',
    name: 'Polo M',
    taxCategory: 'gravado',
    listUnitPriceCents: 11_800,
    minimumUnitPriceCents: 9_000,
    sellable: true,
  };
  async prices() {
    return new Map([[POLO, this.variant]]);
  }
  async igvRateBasisPoints() {
    return this.igv;
  }
  async priceListActive() {
    return this.listActive;
  }
  async activeUser() {
    return this.userActive;
  }
  async place(code: string) {
    return code === '150131' ? { department: 'Lima', province: 'Lima', district: 'San Isidro' } : null;
  }
}

class FakeLedger implements CreditLedger {
  facts_: CreditFacts = { exposureCents: 0, overdueCents: 0, oldestOverdueOn: null };
  async facts() {
    return this.facts_;
  }
}

class FakeConversion implements QuoteConversion {
  constructor(
    private readonly quotes: FakeQuotes,
    private readonly orders: FakeOrders,
  ) {}
  async convert(input: Parameters<QuoteConversion['convert']>[0]) {
    const quote = await this.quotes.findById(input.quoteId);
    if (quote === null) return err(DomainError.notFound('sales.quote_not_found', 'x'));
    if (quote.version !== input.expectedVersion)
      return err(DomainError.conflict('sales.version_mismatch', 'x'));
    const order = input.build(quote, 'VD-000001');
    const accepted = quote.accept(order.id, input.today);
    if (!accepted.ok) return accepted;
    this.quotes.stored.set(quote.id, quote);
    await this.orders.create(order);
    return ok({ order, quoteVersion: quote.version });
  }
}

class FakeOrders implements SalesOrderRepository {
  readonly stored = new Map<string, SalesOrder>();
  async findById(id: string) {
    return this.stored.get(id) ?? null;
  }
  async findByExternal(_channel: SalesChannel, ref: string) {
    return [...this.stored.values()].find((order) => order.snapshot().externalReference === ref) ?? null;
  }
  async create(order: SalesOrder) {
    this.stored.set(order.id, order);
    return true;
  }
  async save(order: SalesOrder, expectedVersion: number) {
    if (expectedVersion === -1) throw new ConcurrencyConflictError('SalesOrder', order.id);
    this.stored.set(order.id, order);
  }
}

class FakeReads implements Pick<B2bReadModel, 'openCounts' | 'customerNames'> {
  async openCounts() {
    return { quotes: 1, orders: 2 };
  }
  known = true;
  async customerNames(ids: readonly string[]) {
    if (!this.known) return new Map<string, { name: string; document: string }>();
    return new Map(ids.map((id) => [id, { name: 'Distribuidora Andina S.A.C.', document: RUC }]));
  }
}

class FakeBus {
  readonly commands: object[] = [];
  approval: 'pending' | 'approved' | 'error' = 'pending';
  allocation: (command: AllocateOrderStockCommand) => AllocationOutcome = (command) => ({
    allocated: command.lines.map((line) => ({ orderLineId: line.orderLineId, warehouseId: 'w1' })),
    pending: [],
    changed: true,
  });
  private n = 0;
  async execute(command: object) {
    this.commands.push(command);
    if (command instanceof RequestApprovalCommand) {
      if (this.approval === 'error') return err(DomainError.conflict('approvals.already_pending', 'x'));
      this.n += 1;
      return ok({ id: `apr-${this.n}`, status: this.approval, version: 0 });
    }
    if (command instanceof AllocateOrderStockCommand) return this.allocation(command);
    return ok(undefined);
  }
  of<T extends object>(type: new (...args: never[]) => T): T[] {
    return this.commands.filter((command): command is T => command instanceof type);
  }
}

function setup() {
  const ids = new SequentialIds();
  const clock = new FixedClock(NOW);
  const customers = new FakeCustomers();
  const quotes = new FakeQuotes();
  const directory = new FakeDirectory();
  const ledger = new FakeLedger();
  const orders = new FakeOrders();
  const fakeReads = new FakeReads();
  const reads = fakeReads as unknown as B2bReadModel;
  const bus = new FakeBus();
  const commandBus = bus as unknown as CommandBus;
  const conversion = new FakeConversion(quotes, orders);
  return {
    ids,
    customers,
    quotes,
    directory,
    ledger,
    orders,
    bus,
    createCustomer: new CreateB2bCustomerHandler(customers, directory, ids),
    updateCustomer: new UpdateB2bCustomerHandler(customers, directory, ids),
    block: new SetB2bCustomerBlockedHandler(customers),
    requestCredit: new RequestCustomerCreditHandler(customers, commandBus, clock),
    suspendCredit: new SuspendCustomerCreditHandler(customers),
    createQuote: new CreateQuoteHandler(customers, quotes, directory, ids, clock),
    updateQuote: new UpdateQuoteHandler(quotes, directory, ids, clock),
    submit: new SubmitQuoteHandler(quotes, customers, commandBus, clock),
    reject: new RejectQuoteHandler(quotes, clock),
    accept: new AcceptQuoteHandler(
      quotes,
      customers,
      directory,
      ledger,
      conversion,
      orders,
      commandBus,
      ids,
      clock,
    ),
    expire: new ExpireQuotesHandler(quotes, clock),
    cancel: new CancelB2bOrderHandler(orders, commandBus, clock),
    reactor: new SalesApprovalReactor(customers, quotes, orders, commandBus, clock),
    getCustomer: new GetB2bCustomerHandler(customers, ledger, reads, clock),
    getQuote: new GetQuoteHandler(quotes, reads, clock),
    reads: fakeReads,
  };
}

type Ctx = ReturnType<typeof setup>;

const customerData = { legalName: 'Distribuidora Andina S.A.C.', fiscalAddress: 'Av. Arequipa 123, Lima' };

async function newCustomer(ctx: Ctx): Promise<string> {
  const created = unwrap(
    await ctx.createCustomer.execute(
      new CreateB2bCustomerCommand(RUC, customerData, [{ name: 'Lucía Ramos' }]),
    ),
  );
  return created.id;
}

async function withCredit(ctx: Ctx, limitCents = 100_000): Promise<string> {
  const id = await newCustomer(ctx);
  ctx.bus.approval = 'approved';
  unwrap(
    await ctx.requestCredit.execute(
      new RequestCustomerCreditCommand(
        id,
        0,
        { limitCents, termsDays: 30, reviewOn: null, notes: null },
        STAFF,
      ),
    ),
  );
  ctx.bus.approval = 'pending';
  return id;
}

const draft = (quantity = 5, discountPercent = 10) => ({
  lines: [{ variantId: POLO, quantity, discountPercent }],
  validUntil: null,
  terms: 'Entrega en 3 días',
});

async function sentQuote(ctx: Ctx, customerId: string, quantity = 5, discount = 10): Promise<string> {
  const { id } = unwrap(
    await ctx.createQuote.execute(new CreateQuoteCommand(customerId, draft(quantity, discount), null)),
  );
  ctx.bus.approval = 'approved';
  unwrap(await ctx.submit.execute(new SubmitQuoteCommand(id, 0, STAFF)));
  ctx.bus.approval = 'pending';
  return id;
}

const closed = (
  documentType: string,
  documentId: string,
  requestId: string,
  outcome: 'approved' | 'rejected' | 'cancelled',
  extra: { automatic?: boolean; system?: 'erp' | 'ecommerce' } = {},
) =>
  new ApprovalRequestClosed(
    requestId,
    extra.system ?? 'erp',
    documentType,
    documentId,
    0,
    outcome,
    extra.automatic ?? false,
    { userId: 'boss', name: 'Jefa' },
    outcome === 'rejected' ? 'Muy alto' : null,
  );

describe('Clientes B2B', () => {
  it('crea, convierte un B2C con el mismo RUC o responde que ya existe', async () => {
    const ctx = setup();
    const created = unwrap(
      await ctx.createCustomer.execute(new CreateB2bCustomerCommand(RUC, customerData, [])),
    );
    expect(created).toEqual({ id: 'id-1', version: 0, upgraded: false });
    ctx.customers.existing = 'b2c';
    expect(
      unwrap(await ctx.createCustomer.execute(new CreateB2bCustomerCommand(RUC, customerData, []))),
    ).toEqual({ id: 'old', version: 1, upgraded: true });
    ctx.customers.existing = 'b2b';
    const exists = await ctx.createCustomer.execute(new CreateB2bCustomerCommand(RUC, customerData, []));
    expect(exists.ok ? null : exists.error.code).toBe('sales.customer_exists');
  });

  it('valida RUC, lista de precios y vendedor', async () => {
    const ctx = setup();
    const bad = await ctx.createCustomer.execute(
      new CreateB2bCustomerCommand('20100070971', customerData, []),
    );
    expect(bad.ok).toBe(false);
    ctx.directory.listActive = false;
    const list = await ctx.createCustomer.execute(
      new CreateB2bCustomerCommand(RUC, { ...customerData, priceListId: LIST }, []),
    );
    expect(list.ok ? null : list.error.code).toBe('sales.price_list_not_found');
    ctx.directory.userActive = false;
    const rep = await ctx.createCustomer.execute(
      new CreateB2bCustomerCommand(RUC, { ...customerData, salesRepUserId: REP }, []),
    );
    expect(rep.ok ? null : rep.error.code).toBe('sales.sales_rep_not_found');
  });

  it('edita con versión, bloquea y reactiva', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const missing = await ctx.updateCustomer.execute(
      new UpdateB2bCustomerCommand('nope', 0, customerData, []),
    );
    expect(missing.ok ? null : missing.error.code).toBe('sales.customer_not_found');
    const stale = await ctx.updateCustomer.execute(new UpdateB2bCustomerCommand(id, 7, customerData, []));
    expect(stale.ok ? null : stale.error.code).toBe('sales.version_mismatch');
    ctx.directory.listActive = false;
    const badList = await ctx.updateCustomer.execute(
      new UpdateB2bCustomerCommand(id, 0, { ...customerData, priceListId: LIST }, []),
    );
    expect(badList.ok).toBe(false);
    const invalid = await ctx.updateCustomer.execute(
      new UpdateB2bCustomerCommand(id, 0, { ...customerData, legalName: '' }, []),
    );
    expect(invalid.ok ? null : invalid.error.code).toBe('sales.invalid_customer');
    const updated = unwrap(
      await ctx.updateCustomer.execute(
        new UpdateB2bCustomerCommand(id, 0, { ...customerData, tradeName: 'Andina' }, [{ name: 'Pedro' }]),
      ),
    );
    expect(updated.version).toBe(1);
    ctx.customers.conflict = true;
    const conflict = await ctx.updateCustomer.execute(new UpdateB2bCustomerCommand(id, 1, customerData, []));
    expect(conflict.ok ? null : conflict.error.code).toBe('sales.version_mismatch');
    ctx.customers.conflict = false;

    expect(unwrap(await ctx.block.execute(new SetB2bCustomerBlockedCommand(id, 1, true))).version).toBe(2);
    expect(unwrap(await ctx.block.execute(new SetB2bCustomerBlockedCommand(id, 2, true))).version).toBe(2);
    const blockedQuote = await ctx.createQuote.execute(new CreateQuoteCommand(id, draft(), null));
    expect(blockedQuote.ok ? null : blockedQuote.error.code).toBe('sales.customer_blocked');
    for (const [customerId, version] of [
      ['nope', 0],
      [id, 9],
    ] as const) {
      const result = await ctx.block.execute(new SetB2bCustomerBlockedCommand(customerId, version, false));
      expect(result.ok).toBe(false);
    }
    ctx.customers.conflict = true;
    const conflict2 = await ctx.block.execute(new SetB2bCustomerBlockedCommand(id, 2, false));
    expect(conflict2.ok ? null : conflict2.error.code).toBe('sales.version_mismatch');
    ctx.customers.conflict = false;
    unwrap(await ctx.block.execute(new SetB2bCustomerBlockedCommand(id, 2, false)));

    const hold = new SetCollectionsHoldHandler(ctx.customers);
    expect(unwrap(await hold.execute(new SetCollectionsHoldCommand(id, true)))).toEqual({ changed: true });
    expect(unwrap(await hold.execute(new SetCollectionsHoldCommand(id, true)))).toEqual({ changed: false });
    expect((await ctx.customers.findById(id))?.snapshot().status).toBe('credit_hold');
    expect(unwrap(await hold.execute(new SetCollectionsHoldCommand(id, false)))).toEqual({ changed: true });
    expect(unwrap(await hold.execute(new SetCollectionsHoldCommand(id, false)))).toEqual({ changed: false });
    const absent = await hold.execute(new SetCollectionsHoldCommand('nope', true));
    expect(absent.ok ? null : absent.error.code).toBe('sales.customer_not_found');
    ctx.customers.conflict = true;
    const raced = await hold.execute(new SetCollectionsHoldCommand(id, true));
    expect(raced.ok ? null : raced.error.code).toBe('sales.version_mismatch');
  });
});

describe('Crédito B2B', () => {
  it('pide la aprobación y la línea rige al aprobarse', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const requested = unwrap(
      await ctx.requestCredit.execute(
        new RequestCustomerCreditCommand(
          id,
          0,
          { limitCents: 500_000, termsDays: 30, reviewOn: null, notes: 'Cliente desde 2024' },
          STAFF,
        ),
      ),
    );
    expect(requested).toMatchObject({ approvalStatus: 'pending', approvalRequestId: 'apr-1' });
    const [approval] = ctx.bus.of(RequestApprovalCommand);
    expect(approval?.input).toMatchObject({
      documentType: 'customer_credit',
      documentId: id,
      amountCents: 500_000,
    });
    const again = await ctx.requestCredit.execute(
      new RequestCustomerCreditCommand(
        id,
        1,
        { limitCents: 1, termsDays: 15, reviewOn: null, notes: null },
        STAFF,
      ),
    );
    expect(again.ok ? null : again.error.code).toBe('sales.credit_request_pending');

    await ctx.reactor.handle(closed('customer_credit', id, 'apr-1', 'approved', { automatic: true }));
    await ctx.reactor.handle(closed('customer_credit', id, 'apr-1', 'approved', { system: 'ecommerce' }));
    expect((await ctx.customers.findById(id))?.paymentTermsDays).toBe(0);
    await ctx.reactor.handle(closed('customer_credit', id, 'otra', 'approved'));
    await ctx.reactor.handle(closed('customer_credit', 'nope', 'apr-1', 'approved'));
    await ctx.reactor.handle(closed('customer_credit', id, 'apr-1', 'approved'));
    const customer = await ctx.customers.findById(id);
    expect(customer?.creditLimitCents).toBe(500_000);
    expect(customer?.paymentTermsDays).toBe(30);
  });

  it('sin política nace aprobada; valida, detecta conflictos y suspende', async () => {
    const ctx = setup();
    const id = await withCredit(ctx);
    expect((await ctx.customers.findById(id))?.snapshot().credit?.status).toBe('active');
    const invalid = await ctx.requestCredit.execute(
      new RequestCustomerCreditCommand(
        id,
        2,
        { limitCents: 0, termsDays: 30, reviewOn: null, notes: null },
        STAFF,
      ),
    );
    expect(invalid.ok ? null : invalid.error.code).toBe('sales.invalid_credit');
    for (const [customerId, version] of [
      ['nope', 0],
      [id, 9],
    ] as const) {
      const result = await ctx.requestCredit.execute(
        new RequestCustomerCreditCommand(
          customerId,
          version,
          { limitCents: 1, termsDays: 30, reviewOn: null, notes: null },
          STAFF,
        ),
      );
      expect(result.ok).toBe(false);
    }
    ctx.bus.approval = 'error';
    const busError = await ctx.requestCredit.execute(
      new RequestCustomerCreditCommand(
        id,
        2,
        { limitCents: 9, termsDays: 30, reviewOn: null, notes: null },
        STAFF,
      ),
    );
    expect(busError.ok ? null : busError.error.code).toBe('approvals.already_pending');
    ctx.bus.approval = 'pending';
    ctx.customers.conflict = true;
    const conflict = await ctx.requestCredit.execute(
      new RequestCustomerCreditCommand(
        id,
        2,
        { limitCents: 9, termsDays: 30, reviewOn: null, notes: null },
        STAFF,
      ),
    );
    expect(conflict.ok ? null : conflict.error.code).toBe('sales.version_mismatch');
    expect(ctx.bus.of(CancelApprovalCommand)).toHaveLength(1);
    ctx.customers.conflict = false;

    expect(
      unwrap(await ctx.suspendCredit.execute(new SuspendCustomerCreditCommand(id, 2, 'Atrasos'))).version,
    ).toBe(3);
    const notActive = await ctx.suspendCredit.execute(new SuspendCustomerCreditCommand(id, 3, null));
    expect(notActive.ok ? null : notActive.error.code).toBe('sales.credit_not_active');
    for (const [customerId, version] of [
      ['nope', 0],
      [id, 9],
    ] as const) {
      expect(
        (await ctx.suspendCredit.execute(new SuspendCustomerCreditCommand(customerId, version, null))).ok,
      ).toBe(false);
    }
    const other = await withCredit(setup());
    expect(other).toBe('id-1');
  });

  it('suspender con conflicto de versión', async () => {
    const ctx = setup();
    const id = await withCredit(ctx);
    ctx.customers.conflict = true;
    const result = await ctx.suspendCredit.execute(new SuspendCustomerCreditCommand(id, 2, null));
    expect(result.ok ? null : result.error.code).toBe('sales.version_mismatch');
  });
});

describe('Cotizaciones', () => {
  it('crea con precios e IGV vigentes, edita y valida', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const missing = await ctx.createQuote.execute(new CreateQuoteCommand('nope', draft(), null));
    expect(missing.ok ? null : missing.error.code).toBe('sales.customer_not_found');
    ctx.directory.userActive = false;
    const rep = await ctx.createQuote.execute(new CreateQuoteCommand(id, draft(), REP));
    expect(rep.ok ? null : rep.error.code).toBe('sales.sales_rep_not_found');
    ctx.directory.userActive = true;
    ctx.directory.igv = null;
    const igv = await ctx.createQuote.execute(new CreateQuoteCommand(id, draft(), null));
    expect(igv.ok ? null : igv.error.code).toBe('sales.igv_rate_missing');
    ctx.directory.igv = 1800;
    const created = unwrap(await ctx.createQuote.execute(new CreateQuoteCommand(id, draft(), REP)));
    expect(created.number).toBe('COT-000001');
    const quote = (await ctx.quotes.findById(created.id))!.snapshot();
    expect(quote).toMatchObject({ status: 'draft', salesRepUserId: REP });
    expect(quote.totals.totalCents).toBe(53_100);

    const edited = unwrap(await ctx.updateQuote.execute(new UpdateQuoteCommand(created.id, 0, draft(10, 0))));
    expect(edited.version).toBe(1);
    expect((await ctx.quotes.findById(created.id))!.snapshot().totals.totalCents).toBe(118_000);
    for (const [quoteId, version] of [
      ['nope', 0],
      [created.id, 9],
    ] as const) {
      expect((await ctx.updateQuote.execute(new UpdateQuoteCommand(quoteId, version, draft()))).ok).toBe(
        false,
      );
    }
    ctx.directory.igv = null;
    expect((await ctx.updateQuote.execute(new UpdateQuoteCommand(created.id, 1, draft()))).ok).toBe(false);
    ctx.directory.igv = 1800;
    ctx.directory.variant = { ...ctx.directory.variant, sellable: false };
    const notSellable = await ctx.updateQuote.execute(new UpdateQuoteCommand(created.id, 1, draft()));
    expect(notSellable.ok ? null : notSellable.error.code).toBe('sales.variant_not_sellable');
    ctx.directory.variant = { ...ctx.directory.variant, sellable: true };
    ctx.quotes.conflict = true;
    const conflict = await ctx.updateQuote.execute(new UpdateQuoteCommand(created.id, 1, draft()));
    expect(conflict.ok ? null : conflict.error.code).toBe('sales.version_mismatch');
  });

  it('el descuento alto pide aprobación y vuelve a borrador si se rechaza', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const { id: quoteId } = unwrap(
      await ctx.createQuote.execute(new CreateQuoteCommand(id, draft(5, 20), null)),
    );
    const submitted = unwrap(await ctx.submit.execute(new SubmitQuoteCommand(quoteId, 0, STAFF)));
    expect(submitted).toMatchObject({ status: 'pending_approval', approvalRequestId: 'apr-1' });
    expect(ctx.bus.of(RequestApprovalCommand)[0]?.input).toMatchObject({
      documentType: 'sales_discount',
      discountPercent: 20,
    });
    const notDraft = await ctx.submit.execute(new SubmitQuoteCommand(quoteId, 1, STAFF));
    expect(notDraft.ok ? null : notDraft.error.code).toBe('sales.invalid_quote_status');
    await ctx.reactor.handle(closed('sales_discount', 'nope', 'apr-1', 'rejected'));
    await ctx.reactor.handle(closed('sales_discount', quoteId, 'apr-1', 'rejected'));
    const back = (await ctx.quotes.findById(quoteId))!.snapshot();
    expect(back.status).toBe('draft');
    expect(back.statusReason).toContain('Muy alto');

    unwrap(await ctx.submit.execute(new SubmitQuoteCommand(quoteId, 2, STAFF)));
    await ctx.reactor.handle(closed('sales_discount', quoteId, 'apr-2', 'approved'));
    expect((await ctx.quotes.findById(quoteId))!.status).toBe('sent');
  });

  it('enviar: errores y retiro de la solicitud si la cotización cambió', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const { id: quoteId } = unwrap(await ctx.createQuote.execute(new CreateQuoteCommand(id, draft(), null)));
    for (const [qid, version] of [
      ['nope', 0],
      [quoteId, 9],
    ] as const) {
      expect((await ctx.submit.execute(new SubmitQuoteCommand(qid, version, STAFF))).ok).toBe(false);
    }
    ctx.bus.approval = 'error';
    expect((await ctx.submit.execute(new SubmitQuoteCommand(quoteId, 0, STAFF))).ok).toBe(false);
    ctx.bus.approval = 'pending';
    ctx.quotes.conflict = true;
    const conflict = await ctx.submit.execute(new SubmitQuoteCommand(quoteId, 0, STAFF));
    expect(conflict.ok ? null : conflict.error.code).toBe('sales.version_mismatch');
    expect(ctx.bus.of(CancelApprovalCommand)).toHaveLength(1);
    ctx.quotes.conflict = false;
    unwrap(await ctx.block.execute(new SetB2bCustomerBlockedCommand(id, 0, true)));
    const blocked = await ctx.submit.execute(new SubmitQuoteCommand(quoteId, 0, STAFF));
    expect(blocked.ok ? null : blocked.error.code).toBe('sales.customer_blocked');
    ctx.customers.stored.delete(id);
    const gone = await ctx.submit.execute(new SubmitQuoteCommand(quoteId, 0, STAFF));
    expect(gone.ok ? null : gone.error.code).toBe('sales.customer_not_found');
  });

  it('el cliente la rechaza; vencida no se rechaza ni acepta', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const quoteId = await sentQuote(ctx, id);
    for (const [qid, version] of [
      ['nope', 0],
      [quoteId, 9],
    ] as const) {
      expect((await ctx.reject.execute(new RejectQuoteCommand(qid, version, 'Precio'))).ok).toBe(false);
    }
    const short = await ctx.reject.execute(new RejectQuoteCommand(quoteId, 1, 'x'));
    expect(short.ok ? null : short.error.code).toBe('sales.invalid_reason');
    ctx.quotes.conflict = true;
    expect((await ctx.reject.execute(new RejectQuoteCommand(quoteId, 1, 'Precio alto'))).ok).toBe(false);
    ctx.quotes.conflict = false;
    expect(unwrap(await ctx.reject.execute(new RejectQuoteCommand(quoteId, 1, 'Precio alto'))).version).toBe(
      2,
    );

    const old = await sentQuote(ctx, id);
    const stored = ctx.quotes.stored.get(old)!;
    ctx.quotes.stored.set(old, Quote.restore({ ...stored.snapshot(), validUntil: '2027-01-01' as IsoDate }));
    const expired = await ctx.reject.execute(new RejectQuoteCommand(old, 1, 'Tarde'));
    expect(expired.ok ? null : expired.error.code).toBe('sales.quote_expired');
    const accepted = await ctx.accept.execute(new AcceptQuoteCommand(old, 1, SHIP_TO, STAFF));
    expect(accepted.ok ? null : accepted.error.code).toBe('sales.quote_expired');
    expect(await ctx.expire.execute()).toEqual({ expired: 2 });
  });
});

describe('Aceptar la cotización', () => {
  it('al contado: pedido VD aprobado y abastecido sin control de crédito', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const quoteId = await sentQuote(ctx, id);
    ctx.ledger.facts_ = { exposureCents: 9_999_999, overdueCents: 0, oldestOverdueOn: null };
    const accepted = unwrap(await ctx.accept.execute(new AcceptQuoteCommand(quoteId, 1, SHIP_TO, STAFF)));
    expect(accepted).toMatchObject({
      salesOrderNumber: 'VD-000001',
      status: 'in_fulfillment',
      creditHoldReasons: [],
      pendingLines: 0,
    });
    const [allocation] = ctx.bus.of(AllocateOrderStockCommand);
    expect(allocation).toMatchObject({ orderId: quoteId, channel: 'b2b', destinationUbigeo: '150131' });
    const order = ctx.orders.stored.get(accepted.salesOrderId)!.snapshot();
    expect(order).toMatchObject({
      channel: 'b2b',
      customerId: id,
      paymentTermsDays: 0,
      invoiceKind: 'factura',
    });
    expect(order.shipTo).toMatchObject({ district: 'San Isidro', reference: null });
    expect((await ctx.quotes.findById(quoteId))!.status).toBe('accepted');
  });

  it('sobre el límite queda retenido y se libera al aprobarse la excepción', async () => {
    const ctx = setup();
    const id = await withCredit(ctx, 60_000);
    const quoteId = await sentQuote(ctx, id);
    ctx.ledger.facts_ = {
      exposureCents: 20_000,
      overdueCents: 5_000,
      oldestOverdueOn: '2026-12-01' as IsoDate,
    };
    const accepted = unwrap(await ctx.accept.execute(new AcceptQuoteCommand(quoteId, 1, SHIP_TO, STAFF)));
    expect(accepted).toMatchObject({ status: 'credit_hold', creditHoldReasons: ['over_limit', 'overdue'] });
    const request = ctx.bus.of(RequestApprovalCommand).at(-1)!;
    expect(request.input).toMatchObject({
      documentType: 'sales_order_credit',
      documentId: accepted.salesOrderId,
    });
    expect(ctx.bus.of(AllocateOrderStockCommand)).toHaveLength(0);

    const cancelHeld = await ctx.cancel.execute(
      new CancelB2bOrderCommand(accepted.salesOrderId, accepted.orderVersion, 'Ya no lo quiere', STAFF),
    );
    expect(cancelHeld.ok ? null : cancelHeld.error.code).toBe('sales.credit_hold_pending');

    await ctx.reactor.handle(closed('sales_order_credit', 'nope', accepted.approvalRequestId!, 'approved'));
    await ctx.reactor.handle(closed('sales_order_credit', accepted.salesOrderId, 'otra', 'approved'));
    await ctx.reactor.handle(
      closed('sales_order_credit', accepted.salesOrderId, accepted.approvalRequestId!, 'approved'),
    );
    expect(ctx.orders.stored.get(accepted.salesOrderId)?.status).toBe('in_fulfillment');
    expect(ctx.bus.of(AllocateOrderStockCommand)).toHaveLength(1);
  });

  it('dentro del límite se aprueba; rechazada la excepción, el pedido queda rechazado', async () => {
    const ctx = setup();
    const id = await withCredit(ctx, 60_000);
    const fits = await sentQuote(ctx, id);
    expect(unwrap(await ctx.accept.execute(new AcceptQuoteCommand(fits, 1, SHIP_TO, STAFF))).status).toBe(
      'in_fulfillment',
    );
    const over = await sentQuote(ctx, id, 50, 0);
    const held = unwrap(await ctx.accept.execute(new AcceptQuoteCommand(over, 1, SHIP_TO, STAFF)));
    await ctx.reactor.handle(
      closed('sales_order_credit', held.salesOrderId, held.approvalRequestId!, 'rejected'),
    );
    expect(ctx.orders.stored.get(held.salesOrderId)?.snapshot()).toMatchObject({ status: 'rejected' });
  });

  it('una excepción sin política se aprueba al instante', async () => {
    const ctx = setup();
    const id = await withCredit(ctx, 10);
    const quoteId = await sentQuote(ctx, id);
    ctx.bus.approval = 'approved';
    const accepted = unwrap(await ctx.accept.execute(new AcceptQuoteCommand(quoteId, 1, SHIP_TO, STAFF)));
    expect(accepted).toMatchObject({
      status: 'in_fulfillment',
      creditHoldReasons: [],
      approvalRequestId: null,
    });
  });

  it('valida la cotización, el cliente, la entrega y retira la solicitud si la conversión falla', async () => {
    const ctx = setup();
    const id = await withCredit(ctx, 10);
    const quoteId = await sentQuote(ctx, id);
    for (const [qid, version] of [
      ['nope', 0],
      [quoteId, 9],
    ] as const) {
      expect((await ctx.accept.execute(new AcceptQuoteCommand(qid, version, SHIP_TO, STAFF))).ok).toBe(false);
    }
    for (const shipTo of [
      { ...SHIP_TO, recipientName: 'A' },
      { ...SHIP_TO, phone: 'llamar' },
    ]) {
      const result = await ctx.accept.execute(new AcceptQuoteCommand(quoteId, 1, shipTo, STAFF));
      expect(result.ok ? null : result.error.code).toBe('sales.invalid_ship_to');
    }
    const ubigeo = await ctx.accept.execute(
      new AcceptQuoteCommand(quoteId, 1, { ...SHIP_TO, ubigeoCode: '999999' }, STAFF),
    );
    expect(ubigeo.ok ? null : ubigeo.error.code).toBe('sales.ubigeo_not_found');
    ctx.bus.approval = 'error';
    expect((await ctx.accept.execute(new AcceptQuoteCommand(quoteId, 1, SHIP_TO, STAFF))).ok).toBe(false);
    ctx.bus.approval = 'pending';
    // Otro guardó la cotización entre la lectura y la transacción.
    const conversion = (ctx.accept as unknown as { conversion: QuoteConversion }).conversion;
    const original = conversion.convert.bind(conversion);
    conversion.convert = async () => err(DomainError.conflict('sales.version_mismatch', 'x'));
    expect((await ctx.accept.execute(new AcceptQuoteCommand(quoteId, 1, SHIP_TO, STAFF))).ok).toBe(false);
    expect(ctx.bus.of(CancelApprovalCommand)).toHaveLength(1);
    conversion.convert = original;
    const blocked = setup();
    const blockedId = await newCustomer(blocked);
    const blockedQuote = await sentQuote(blocked, blockedId);
    unwrap(await blocked.block.execute(new SetB2bCustomerBlockedCommand(blockedId, 0, true)));
    const result = await blocked.accept.execute(new AcceptQuoteCommand(blockedQuote, 1, SHIP_TO, STAFF));
    expect(result.ok ? null : result.error.code).toBe('sales.customer_blocked');
    blocked.customers.stored.delete(blockedId);
    const gone = await blocked.accept.execute(new AcceptQuoteCommand(blockedQuote, 1, SHIP_TO, STAFF));
    expect(gone.ok ? null : gone.error.code).toBe('sales.customer_not_found');
  });
});

describe('Pedidos B2B y consultas', () => {
  it('anula un pedido sin despachar y libera su stock', async () => {
    const ctx = setup();
    const id = await newCustomer(ctx);
    const quoteId = await sentQuote(ctx, id);
    const accepted = unwrap(await ctx.accept.execute(new AcceptQuoteCommand(quoteId, 1, SHIP_TO, STAFF)));
    for (const [orderId, version, reason] of [
      ['nope', 0, 'Motivo'],
      [accepted.salesOrderId, 9, 'Motivo'],
      [accepted.salesOrderId, accepted.orderVersion, 'x'],
    ] as const) {
      expect((await ctx.cancel.execute(new CancelB2bOrderCommand(orderId, version, reason, STAFF))).ok).toBe(
        false,
      );
    }
    const cancelled = unwrap(
      await ctx.cancel.execute(
        new CancelB2bOrderCommand(accepted.salesOrderId, accepted.orderVersion, 'Ya no', STAFF),
      ),
    );
    expect(ctx.orders.stored.get(accepted.salesOrderId)?.status).toBe('cancelled');
    expect(ctx.bus.of(ReleaseOrderStockCommand)[0]).toMatchObject({ orderId: quoteId, channel: 'b2b' });
    const twice = await ctx.cancel.execute(
      new CancelB2bOrderCommand(accepted.salesOrderId, cancelled.version, 'Otra vez', STAFF),
    );
    expect(twice.ok ? null : twice.error.code).toBe('sales.order_cancelled');
  });

  it('el reactor registra los errores sin lanzar', async () => {
    const ctx = setup();
    (ctx.customers as unknown as { findById: () => Promise<never> }).findById = async () => {
      throw new Error('BD caída');
    };
    await expect(
      ctx.reactor.handle(closed('customer_credit', 'x', 'y', 'approved')),
    ).resolves.toBeUndefined();
  });

  it('detalle del cliente con su uso de crédito y de la cotización con su estado efectivo', async () => {
    const ctx = setup();
    expect(await ctx.getCustomer.execute(new GetB2bCustomerQuery('nope'))).toBeNull();
    expect(await ctx.getQuote.execute(new GetQuoteQuery('nope'))).toBeNull();
    const id = await withCredit(ctx, 100_000);
    ctx.ledger.facts_ = { exposureCents: 30_000, overdueCents: 0, oldestOverdueOn: null };
    expect(await ctx.getCustomer.execute(new GetB2bCustomerQuery(id))).toMatchObject({
      creditUse: { exposureCents: 30_000, availableCents: 70_000 },
      openQuotes: 1,
      openOrders: 2,
    });
    const quoteId = await sentQuote(ctx, id);
    const stored = ctx.quotes.stored.get(quoteId)!;
    ctx.quotes.stored.set(
      quoteId,
      Quote.restore({ ...stored.snapshot(), validUntil: '2027-01-01' as IsoDate }),
    );
    expect(await ctx.getQuote.execute(new GetQuoteQuery(quoteId))).toMatchObject({
      status: 'expired',
      customerDocument: RUC,
    });
    ctx.reads.known = false;
    expect(await ctx.getQuote.execute(new GetQuoteQuery(quoteId))).toMatchObject({
      customerName: '',
      customerDocument: '',
    });
    const cash = setup();
    const cashId = await newCustomer(cash);
    expect((await cash.getCustomer.execute(new GetB2bCustomerQuery(cashId)))?.creditUse.availableCents).toBe(
      0,
    );
  });
});

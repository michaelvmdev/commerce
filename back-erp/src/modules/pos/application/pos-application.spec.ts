import { type CommandBus } from '@nestjs/cqrs';
import { DomainError, err, FixedClock, ok, type Result } from '@commerce/kernel';

import { SequentialIds } from '../../../../test/support/iam-fakes';
import {
  AnnulSalesOrderInvoiceCommand,
  CreditSalesOrderLinesCommand,
  IssueSalesOrderInvoiceCommand,
} from '../../billing/application/sales-order-invoices';
import {
  type CreditPspChargeCommand,
  OpenMarketplaceReceivableCommand,
} from '../../receivables/application/marketplace-receivables';
import { PosRegister } from '../domain/pos-register';
import { type CatalogItem } from '../domain/pos-sale';
import { type CashFlows, PosSession } from '../domain/pos-session';
import {
  type CashMovementRecord,
  type PendingReturn,
  type PendingSale,
  type PosPolicy,
  type PosReferenceData,
  type PosRegisterRepository,
  type PosReturns,
  type PosSales,
  type PosSessionRepository,
  type RecordReturnInput,
  type RecordSaleInput,
  type ReturnableSale,
} from './ports';
import {
  CreatePosReturnCommand,
  CreatePosReturnHandler,
  CreatePosSaleCommand,
  CreatePosSaleHandler,
  PosReturnCompleter,
  PosSaleCompleter,
  RetryPosReturnCommand,
  RetryPosReturnHandler,
  RetryPosSaleCommand,
  RetryPosSaleHandler,
  retryDelayMs,
  RunPosPendingStepsHandler,
} from './sale-commands';
import {
  ClosePosSessionCommand,
  ClosePosSessionHandler,
  CreatePosRegisterCommand,
  CreatePosRegisterHandler,
  OpenPosSessionCommand,
  OpenPosSessionHandler,
  RegisterCashMovementCommand,
  RegisterCashMovementHandler,
  UpdatePosRegisterCommand,
  UpdatePosRegisterHandler,
} from './session-commands';

const NOW = new Date('2026-12-26T15:00:00.000Z');
const CASHIER = { userId: 'u-1', name: 'Ana Caja' };
const OTHER = { userId: 'u-2', name: 'Luis Caja' };
const SALE_ID = '0193a1b2-c3d4-7e5f-8a6b-aaaaaaaaaaaa';

const codeOf = (result: Result<unknown, DomainError>) => (result.ok ? 'ok' : result.error.code);
const conflict = (code: string) => DomainError.conflict(code, code);

class FakeRegisters implements PosRegisterRepository {
  readonly rows = new Map<string, PosRegister>();
  failCreate: DomainError | null = null;

  findById(id: string) {
    return Promise.resolve(this.rows.get(id) ?? null);
  }
  create(register: PosRegister): Promise<Result<void, DomainError>> {
    if (this.failCreate !== null) return Promise.resolve(err(this.failCreate));
    this.rows.set(register.id, register);
    return Promise.resolve(ok(undefined));
  }
  save(register: PosRegister, expectedVersion: number): Promise<Result<void, DomainError>> {
    if (register.version !== expectedVersion + 1)
      return Promise.resolve(err(conflict('pos.version_mismatch')));
    this.rows.set(register.id, register);
    return Promise.resolve(ok(undefined));
  }
}

class FakeReference implements PosReferenceData {
  warehouses = new Map([
    ['w-1', { isActive: true, hasDefaultLocation: true }],
    ['w-off', { isActive: false, hasDefaultLocation: true }],
  ]);
  lists = new Map([
    ['pl-1', { isActive: true, pricesIncludeTax: true }],
    ['pl-net', { isActive: true, pricesIncludeTax: false }],
  ]);
  items = new Map<string, CatalogItem>([
    [
      'v-1',
      {
        variantId: 'v-1',
        sku: 'POLO-M',
        description: 'Polo M',
        unitPriceCents: 5_900,
        taxCategory: 'gravado',
        sellable: true,
      },
    ],
  ]);
  warehouse(id: string) {
    return Promise.resolve(this.warehouses.get(id) ?? null);
  }
  priceList(id: string) {
    return Promise.resolve(this.lists.get(id) ?? null);
  }
  catalog() {
    return Promise.resolve(this.items);
  }
}

class FakePolicy implements PosPolicy {
  igv: number | null = 1_800;
  threshold: number | null = 70_000;
  window = 30;
  igvRateBasisPoints() {
    return Promise.resolve(this.igv);
  }
  maxDiscountBasisPoints() {
    return Promise.resolve(1_000);
  }
  cashToleranceCents() {
    return Promise.resolve(0);
  }
  identificationThresholdCents() {
    return Promise.resolve(this.threshold);
  }
  returnWindowDays() {
    return Promise.resolve(this.window);
  }
}

class FakeSessions implements PosSessionRepository {
  readonly rows = new Map<string, PosSession>();
  readonly movements: CashMovementRecord[] = [];
  flowsOf: CashFlows = { cashSalesCents: 0, cashRefundsCents: 0, payInCents: 0, payOutCents: 0 };
  cashOnHand = 1_000;
  failOpen: DomainError | null = null;
  failMovement: DomainError | null = null;
  failClose: DomainError | null = null;
  private seq = 0;

  findById(id: string) {
    return Promise.resolve(this.rows.get(id) ?? null);
  }
  open(build: (input: { number: string; previousCashCents: number }) => Result<PosSession, DomainError>) {
    if (this.failOpen !== null) return Promise.resolve(err(this.failOpen));
    const built = build({
      number: `TUR-${String(++this.seq).padStart(6, '0')}`,
      previousCashCents: this.cashOnHand,
    });
    if (built.ok) this.rows.set(built.value.id, built.value);
    return Promise.resolve(built);
  }
  flows() {
    return Promise.resolve(this.flowsOf);
  }
  addMovement(_sessionId: string, movement: CashMovementRecord): Promise<Result<void, DomainError>> {
    if (this.failMovement !== null) return Promise.resolve(err(this.failMovement));
    this.movements.push(movement);
    return Promise.resolve(ok(undefined));
  }
  close(): Promise<Result<void, DomainError>> {
    return Promise.resolve(this.failClose === null ? ok(undefined) : err(this.failClose));
  }
}

class FakeSales implements PosSales {
  readonly pending = new Map<string, PendingSale>();
  readonly returnable = new Map<string, ReturnableSale>();
  readonly recorded: RecordSaleInput[] = [];
  readonly failed: { id: string; error: string; next: Date }[] = [];
  failRecord: DomainError | null = null;
  dueIds: string[] = [];

  findPending(id: string) {
    return Promise.resolve(this.pending.get(id) ?? null);
  }
  findReturnable(id: string) {
    return Promise.resolve(this.returnable.get(id) ?? null);
  }
  record(input: RecordSaleInput): Promise<Result<{ number: string; created: boolean }, DomainError>> {
    if (this.failRecord !== null) return Promise.resolve(err(this.failRecord));
    this.recorded.push(input);
    this.pending.set(input.saleId, {
      id: input.saleId,
      number: 'POS-000001',
      salesOrderId: 'so-1',
      sessionId: input.sessionId,
      status: 'pending',
      totalCents: input.totals.totalCents,
      changeCents: input.changeCents,
      attempts: 0,
      lastError: null,
      createdAt: input.now,
      payments: input.payments
        .filter((p) => p.provider !== null)
        .map((p) => ({
          provider: p.provider!,
          operationNumber: p.operationNumber!,
          amountCents: p.amountCents,
        })),
    });
    return Promise.resolve(ok({ number: 'POS-000001', created: true }));
  }
  markCompleted(id: string) {
    const sale = this.pending.get(id)!;
    this.pending.set(id, { ...sale, status: 'completed' });
    return Promise.resolve();
  }
  markFailed(id: string, error: string, next: Date) {
    this.failed.push({ id, error, next });
    const sale = this.pending.get(id)!;
    this.pending.set(id, { ...sale, attempts: sale.attempts + 1, lastError: error });
    return Promise.resolve();
  }
  due() {
    return Promise.resolve(this.dueIds);
  }
}

class FakeReturns implements PosReturns {
  readonly pending = new Map<string, PendingReturn>();
  readonly recorded: RecordReturnInput[] = [];
  failRecord: DomainError | null = null;
  dueIds: string[] = [];

  findPending(id: string) {
    return Promise.resolve(this.pending.get(id) ?? null);
  }
  record(input: RecordReturnInput): Promise<Result<{ number: string }, DomainError>> {
    if (this.failRecord !== null) return Promise.resolve(err(this.failRecord));
    this.recorded.push(input);
    this.pending.set(input.returnId, {
      id: input.returnId,
      number: 'DPOS-000001',
      kind: input.kind,
      reason: input.reason,
      saleNumber: input.sale.number,
      salesOrderId: input.sale.salesOrderId,
      status: 'pending',
      attempts: 0,
      createdAt: input.now,
      lines: input.lines.map((l) => ({
        salesOrderLineId: l.salesOrderLineId,
        quantity: l.quantity,
        amountCents: l.amountCents,
        taxCents: l.taxCents,
      })),
      refunds: input.refunds
        .filter((r) => r.payment !== null)
        .map((r) => ({
          lineNumber: r.lineNumber,
          provider: r.payment!.provider!,
          operationNumber: r.payment!.operationNumber!,
          amountCents: r.amountCents,
        })),
    });
    return Promise.resolve(ok({ number: 'DPOS-000001' }));
  }
  markCompleted(id: string) {
    this.pending.set(id, { ...this.pending.get(id)!, status: 'completed' });
    return Promise.resolve();
  }
  markFailed(id: string) {
    const item = this.pending.get(id)!;
    this.pending.set(id, { ...item, attempts: item.attempts + 1 });
    return Promise.resolve();
  }
  due() {
    return Promise.resolve(this.dueIds);
  }
}

function setup() {
  const clock = new FixedClock(NOW);
  const ids = new SequentialIds();
  const registers = new FakeRegisters();
  const reference = new FakeReference();
  const policy = new FakePolicy();
  const sessions = new FakeSessions();
  const sales = new FakeSales();
  const returns = new FakeReturns();
  const executed: object[] = [];
  const failures = new Map<string, DomainError | Error>();
  const results = new Map<string, unknown>();
  const commandBus = {
    execute: (command: object) => {
      executed.push(command);
      const failure = failures.get(command.constructor.name);
      if (failure instanceof Error && !(failure instanceof DomainError)) return Promise.reject(failure);
      if (failure !== undefined) return Promise.resolve(err(failure));
      return Promise.resolve(ok(results.get(command.constructor.name) ?? 'applied'));
    },
  } as unknown as CommandBus;
  const saleCompleter = new PosSaleCompleter(sales, commandBus, clock);
  const returnCompleter = new PosReturnCompleter(returns, commandBus, clock);
  const register = PosRegister.create({
    id: 'r-1',
    code: 'MIR01',
    name: 'Caja 1',
    warehouseId: 'w-1',
    priceListId: null,
    isActive: true,
  });
  if (!register.ok) throw new Error('caja');
  registers.rows.set('r-1', register.value);
  const session = PosSession.open({
    id: 's-1',
    number: 'TUR-000001',
    registerId: 'r-1',
    cashier: CASHIER,
    previousCashCents: 1_000,
    openingFloatCents: 1_000,
    now: NOW,
  });
  if (!session.ok) throw new Error('turno');
  sessions.rows.set('s-1', session.value);
  return {
    clock,
    ids,
    registers,
    reference,
    policy,
    sessions,
    sales,
    returns,
    executed,
    failures,
    results,
    commandBus,
    saleCompleter,
    returnCompleter,
    createSale: new CreatePosSaleHandler(sessions, registers, reference, policy, sales, saleCompleter, clock),
    createReturn: new CreatePosReturnHandler(sessions, policy, sales, returns, returnCompleter, ids, clock),
  };
}

const saleInput = (over: Partial<CreatePosSaleCommand['input']> = {}): CreatePosSaleCommand['input'] => ({
  saleId: SALE_ID,
  invoiceKind: 'boleta',
  buyer: null,
  lines: [{ variantId: 'v-1', quantity: 2, discountPercent: '10' }],
  payments: [
    {
      medium: 'cash',
      provider: null,
      amountCents: 5_620,
      tenderedCents: 6_000,
      operationNumber: null,
      cardBrand: null,
      cardLast4: null,
    },
    {
      medium: 'card',
      provider: 'niubiz',
      amountCents: 5_000,
      tenderedCents: null,
      operationNumber: 'OP-77',
      cardBrand: 'VISA',
      cardLast4: '4242',
    },
  ],
  ...over,
});

describe('cajas', () => {
  it('crea una caja validando almacén y lista', async () => {
    const t = setup();
    const handler = new CreatePosRegisterHandler(t.registers, t.reference, t.ids);
    const base = { code: 'mir02', name: 'Caja 2', warehouseId: 'w-1', priceListId: 'pl-1', isActive: true };
    const created = await handler.execute(new CreatePosRegisterCommand(base));
    expect(created.ok && t.registers.rows.get(created.value.id)?.snapshot().code).toBe('MIR02');
    expect(codeOf(await handler.execute(new CreatePosRegisterCommand({ ...base, code: '!' })))).toBe(
      'pos.invalid_register',
    );
    expect(
      codeOf(await handler.execute(new CreatePosRegisterCommand({ ...base, warehouseId: 'w-off' }))),
    ).toBe('pos.warehouse_not_found');
    expect(
      codeOf(await handler.execute(new CreatePosRegisterCommand({ ...base, priceListId: 'pl-net' }))),
    ).toBe('pos.price_list_not_found');
    t.registers.failCreate = conflict('pos.register_code_taken');
    expect(codeOf(await handler.execute(new CreatePosRegisterCommand(base)))).toBe('pos.register_code_taken');
  });

  it('actualiza con concurrencia optimista', async () => {
    const t = setup();
    const handler = new UpdatePosRegisterHandler(t.registers, t.reference);
    const settings = { name: 'Caja principal', warehouseId: 'w-1', priceListId: null, isActive: true };
    expect(codeOf(await handler.execute(new UpdatePosRegisterCommand('r-9', 0, settings)))).toBe(
      'pos.register_not_found',
    );
    expect(codeOf(await handler.execute(new UpdatePosRegisterCommand('r-1', 5, settings)))).toBe(
      'pos.version_mismatch',
    );
    expect(
      codeOf(await handler.execute(new UpdatePosRegisterCommand('r-1', 0, { ...settings, name: '' }))),
    ).toBe('pos.invalid_register');
    expect(
      codeOf(
        await handler.execute(new UpdatePosRegisterCommand('r-1', 0, { ...settings, warehouseId: 'w-9' })),
      ),
    ).toBe('pos.warehouse_not_found');
    const updated = await handler.execute(new UpdatePosRegisterCommand('r-1', 0, settings));
    expect(updated.ok && updated.value).toEqual({ id: 'r-1', version: 1 });
  });
});

describe('turnos', () => {
  it('abre el turno con el efectivo que dejó el anterior', async () => {
    const t = setup();
    const handler = new OpenPosSessionHandler(t.registers, t.sessions, t.ids, t.clock);
    const opened = await handler.execute(new OpenPosSessionCommand('r-1', 1_000, OTHER));
    expect(opened.ok && opened.value).toMatchObject({
      number: 'TUR-000001',
      previousCashCents: 1_000,
      version: 0,
    });
    expect(codeOf(await handler.execute(new OpenPosSessionCommand('r-9', 0, OTHER)))).toBe(
      'pos.register_not_found',
    );
    t.sessions.failOpen = conflict('pos.session_already_open');
    expect(codeOf(await handler.execute(new OpenPosSessionCommand('r-1', 0, OTHER)))).toBe(
      'pos.session_already_open',
    );
    t.registers.rows
      .get('r-1')!
      .update({ name: 'Caja 1', warehouseId: 'w-1', priceListId: null, isActive: false });
    expect(codeOf(await handler.execute(new OpenPosSessionCommand('r-1', 0, OTHER)))).toBe(
      'pos.register_inactive',
    );
  });

  it('registra ingresos y retiros del cajero', async () => {
    const t = setup();
    const handler = new RegisterCashMovementHandler(t.sessions, t.ids, t.clock);
    const input = { kind: 'pay_out' as const, amountCents: 400, reason: 'Pago de movilidad' };
    const added = await handler.execute(new RegisterCashMovementCommand('s-1', input, CASHIER));
    expect(added.ok && t.sessions.movements[0]).toMatchObject({ kind: 'pay_out', amountCents: 400, at: NOW });
    expect(codeOf(await handler.execute(new RegisterCashMovementCommand('s-9', input, CASHIER)))).toBe(
      'pos.session_not_found',
    );
    expect(codeOf(await handler.execute(new RegisterCashMovementCommand('s-1', input, OTHER)))).toBe(
      'pos.not_session_cashier',
    );
    expect(
      codeOf(
        await handler.execute(
          new RegisterCashMovementCommand('s-1', { ...input, amountCents: 5_000 }, CASHIER),
        ),
      ),
    ).toBe('pos.insufficient_cash');
    t.sessions.failMovement = conflict('pos.session_closed');
    expect(codeOf(await handler.execute(new RegisterCashMovementCommand('s-1', input, CASHIER)))).toBe(
      'pos.session_closed',
    );
  });

  it('cierra el propio turno o, con permiso, el de otro', async () => {
    const t = setup();
    const handler = new ClosePosSessionHandler(t.sessions, t.policy, t.clock);
    const input = { countedCashCents: 1_000, depositCents: 600, notes: null };
    expect(
      codeOf(
        await handler.execute(new ClosePosSessionCommand('s-9', 0, input, { ...CASHIER, permissions: [] })),
      ),
    ).toBe('pos.session_not_found');
    expect(
      codeOf(
        await handler.execute(new ClosePosSessionCommand('s-1', 3, input, { ...CASHIER, permissions: [] })),
      ),
    ).toBe('pos.version_mismatch');
    expect(
      codeOf(
        await handler.execute(new ClosePosSessionCommand('s-1', 0, input, { ...OTHER, permissions: [] })),
      ),
    ).toBe('pos.not_session_cashier');
    expect(
      codeOf(
        await handler.execute(
          new ClosePosSessionCommand(
            's-1',
            0,
            { ...input, countedCashCents: 900 },
            { ...CASHIER, permissions: [] },
          ),
        ),
      ),
    ).toBe('pos.closing_notes_required');
    t.sessions.failClose = conflict('pos.session_changed');
    expect(
      codeOf(
        await handler.execute(new ClosePosSessionCommand('s-1', 0, input, { ...CASHIER, permissions: [] })),
      ),
    ).toBe('pos.session_changed');
  });

  it('un supervisor cierra el turno que otro dejó abierto', async () => {
    const t = setup();
    const handler = new ClosePosSessionHandler(t.sessions, t.policy, t.clock);
    const closed = await handler.execute(
      new ClosePosSessionCommand(
        's-1',
        0,
        { countedCashCents: 1_000, depositCents: 0, notes: null },
        { ...OTHER, permissions: ['erp:pos.manage'] },
      ),
    );
    expect(closed.ok && closed.value).toMatchObject({ version: 1, differenceCents: 0, closedBy: OTHER });
  });
});

describe('ventas', () => {
  it('vende, emite el comprobante y abre la cuenta por cobrar de la tarjeta', async () => {
    const t = setup();
    const sold = await t.createSale.execute(new CreatePosSaleCommand('s-1', saleInput(), CASHIER));
    expect(sold.ok && sold.value).toEqual({
      id: SALE_ID,
      number: 'POS-000001',
      status: 'completed',
      totalCents: 10_620,
      changeCents: 380,
      pendingReason: null,
    });
    expect(t.sales.recorded[0]).toMatchObject({ warehouseId: 'w-1', buyer: { anonymous: true } });
    expect(t.executed[0]).toBeInstanceOf(IssueSalesOrderInvoiceCommand);
    expect(t.executed[1]).toBeInstanceOf(OpenMarketplaceReceivableCommand);
    expect((t.executed[1] as OpenMarketplaceReceivableCommand).input).toMatchObject({
      provider: 'niubiz',
      externalOrderId: 'OP-77',
      amountCents: 5_000,
    });
    // Repetida: la misma venta, sin volver a registrarla.
    const again = await t.createSale.execute(new CreatePosSaleCommand('s-1', saleInput(), CASHIER));
    expect(again.ok && again.value).toMatchObject({
      status: 'completed',
      totalCents: 10_620,
      changeCents: 380,
    });
    expect(t.sales.recorded).toHaveLength(1);
    expect(codeOf(await t.createSale.execute(new CreatePosSaleCommand('s-2', saleInput(), CASHIER)))).toBe(
      'pos.sale_id_taken',
    );
  });

  it('deja la venta pendiente si falla un paso y la reintenta', async () => {
    const t = setup();
    t.failures.set('IssueSalesOrderInvoiceCommand', conflict('billing.igv_rate_missing'));
    const sold = await t.createSale.execute(new CreatePosSaleCommand('s-1', saleInput(), CASHIER));
    expect(sold.ok && sold.value).toMatchObject({
      status: 'pending',
      pendingReason: expect.stringContaining('Comprobante'),
    });
    expect(t.sales.failed[0]!.next).toEqual(new Date(NOW.getTime() + retryDelayMs(1)));
    t.failures.delete('IssueSalesOrderInvoiceCommand');
    t.failures.set('OpenMarketplaceReceivableCommand', conflict('receivables.x'));
    const retry = new RetryPosSaleHandler(t.saleCompleter);
    const pending = await retry.execute(new RetryPosSaleCommand(SALE_ID));
    expect(pending.ok && pending.value.pendingReason).toContain('Cuenta por cobrar niubiz');
    t.failures.set('OpenMarketplaceReceivableCommand', new Error('se cayó'));
    const thrown = await retry.execute(new RetryPosSaleCommand(SALE_ID));
    expect(thrown.ok && thrown.value.pendingReason).toBe('se cayó');
    t.failures.clear();
    const done = await retry.execute(new RetryPosSaleCommand(SALE_ID));
    expect(done.ok && done.value.status).toBe('completed');
    expect(codeOf(await retry.execute(new RetryPosSaleCommand('nada')))).toBe('pos.sale_not_found');
    expect((await retry.execute(new RetryPosSaleCommand(SALE_ID))).ok).toBe(true);
    expect(retryDelayMs(30)).toBe(3_600_000);
  });

  it('rechaza ventas que no cumplen las reglas', async () => {
    const t = setup();
    const sell = (input = saleInput(), session = 's-1', staff = CASHIER) =>
      t.createSale.execute(new CreatePosSaleCommand(session, input, staff));
    expect(codeOf(await sell(saleInput(), 's-9'))).toBe('pos.session_not_found');
    expect(codeOf(await sell(saleInput(), 's-1', OTHER))).toBe('pos.not_session_cashier');
    expect(
      codeOf(await sell(saleInput({ lines: [{ variantId: 'v-1', quantity: 1, discountPercent: '20' }] }))),
    ).toBe('pos.discount_exceeds_policy');
    expect(codeOf(await sell(saleInput({ invoiceKind: 'factura' })))).toBe('pos.buyer_required');
    expect(codeOf(await sell(saleInput({ payments: saleInput().payments.slice(0, 1) })))).toBe(
      'pos.payments_mismatch',
    );
    t.sales.failRecord = DomainError.businessRule('inventory.insufficient_stock', 'sin stock');
    expect(codeOf(await sell())).toBe('inventory.insufficient_stock');
    t.policy.igv = null;
    expect(codeOf(await sell())).toBe('pos.igv_rate_missing');
    t.registers.rows
      .get('r-1')!
      .update({ name: 'Caja 1', warehouseId: 'w-1', priceListId: null, isActive: false });
    expect(codeOf(await sell())).toBe('pos.register_inactive');
  });
});

describe('anulación y devolución', () => {
  const returnable = (over: Partial<ReturnableSale> = {}): ReturnableSale => ({
    id: SALE_ID,
    number: 'POS-000001',
    sessionId: 's-1',
    registerId: 'r-1',
    warehouseId: 'w-1',
    salesOrderId: 'so-1',
    status: 'completed',
    createdAt: NOW,
    lines: [
      {
        salesOrderLineId: 'l-1',
        variantId: 'v-1',
        sku: 'POLO-M',
        quantity: 2,
        quantityReturned: 0,
        totalCents: 10_620,
        taxCents: 1_620,
        returnedAmountCents: 0,
        returnedTaxCents: 0,
        unitCostCents: 2_000,
      },
    ],
    payments: [
      {
        id: 'p-1',
        medium: 'cash',
        provider: null,
        operationNumber: null,
        amountCents: 5_620,
        refundedCents: 0,
      },
      {
        id: 'p-2',
        medium: 'card',
        provider: 'niubiz',
        operationNumber: 'OP-77',
        amountCents: 5_000,
        refundedCents: 0,
      },
    ],
    ...over,
  });
  const input = (over: Partial<CreatePosReturnCommand['input']> = {}): CreatePosReturnCommand['input'] => ({
    kind: 'return',
    sessionId: 's-1',
    reason: 'Talla equivocada',
    lines: [{ salesOrderLineId: 'l-1', quantity: 1, toStatus: 'available' }],
    refunds: null,
    ...over,
  });

  it('anula la venta en su turno: nota de crédito total y abono al adquirente', async () => {
    const t = setup();
    t.sales.returnable.set(SALE_ID, returnable());
    t.sessions.flowsOf = { ...t.sessions.flowsOf, cashSalesCents: 5_620 };
    const voided = await t.createReturn.execute(
      new CreatePosReturnCommand(SALE_ID, input({ kind: 'void', lines: [] }), CASHIER),
    );
    expect(voided.ok && voided.value).toMatchObject({
      status: 'completed',
      amountCents: 10_620,
      number: 'DPOS-000001',
    });
    expect(t.returns.recorded[0]!.refunds.map((r) => [r.medium, r.amountCents])).toEqual([
      ['cash', 5_620],
      ['card', 5_000],
    ]);
    expect(t.executed[0]).toBeInstanceOf(AnnulSalesOrderInvoiceCommand);
    expect((t.executed[1] as CreditPspChargeCommand).input).toMatchObject({
      provider: 'niubiz',
      chargeId: 'OP-77',
      externalId: 'DPOS-000001:2',
      amountCents: 5_000,
    });
  });

  it('devuelve parte con nota motivo 07 y queda pendiente si el comprobante no está vigente', async () => {
    const t = setup();
    t.sales.returnable.set(SALE_ID, returnable());
    t.results.set('CreditSalesOrderLinesCommand', 'stale');
    const returned = await t.createReturn.execute(
      new CreatePosReturnCommand(
        SALE_ID,
        input({ refunds: [{ medium: 'card', paymentId: 'p-2', amountCents: 5_310 }] }),
        CASHIER,
      ),
    );
    expect(codeOf(returned)).toBe('pos.refund_exceeds_payment');
    const ok2 = await t.createReturn.execute(
      new CreatePosReturnCommand(
        SALE_ID,
        input({
          refunds: [
            { medium: 'card', paymentId: 'p-2', amountCents: 5_000 },
            { medium: 'cash', paymentId: null, amountCents: 310 },
          ],
        }),
        CASHIER,
      ),
    );
    expect(ok2.ok && ok2.value).toMatchObject({ status: 'pending', amountCents: 5_310 });
    expect(ok2.ok && ok2.value.pendingReason).toContain('comprobante vigente');
    const credit = t.executed.find(
      (c) => c instanceof CreditSalesOrderLinesCommand,
    ) as CreditSalesOrderLinesCommand;
    expect(credit.items).toEqual([
      { salesOrderLineId: 'l-1', quantity: 1, totalCents: 5_310, taxCents: 810 },
    ]);
    const retry = new RetryPosReturnHandler(t.returnCompleter);
    t.results.delete('CreditSalesOrderLinesCommand');
    t.failures.set('CreditPspChargeCommand', conflict('receivables.charge_not_found'));
    const failed = await retry.execute(new RetryPosReturnCommand(ok2.ok ? ok2.value.id : ''));
    expect(failed.ok && failed.value.pendingReason).toContain('Cuenta por cobrar niubiz');
    t.failures.set('CreditPspChargeCommand', new Error('caído'));
    expect((await retry.execute(new RetryPosReturnCommand(ok2.ok ? ok2.value.id : ''))).ok).toBe(true);
    t.failures.set('CreditSalesOrderLinesCommand', conflict('billing.invoice_not_found'));
    const noteFailed = await retry.execute(new RetryPosReturnCommand(ok2.ok ? ok2.value.id : ''));
    expect(noteFailed.ok && noteFailed.value.pendingReason).toContain('Nota de crédito');
    t.failures.clear();
    const done = await retry.execute(new RetryPosReturnCommand(ok2.ok ? ok2.value.id : ''));
    expect(done.ok && done.value.status).toBe('completed');
    expect((await retry.execute(new RetryPosReturnCommand(ok2.ok ? ok2.value.id : ''))).ok).toBe(true);
    expect(codeOf(await retry.execute(new RetryPosReturnCommand('nada')))).toBe('pos.return_not_found');
  });

  it('rechaza devoluciones que no cumplen las reglas', async () => {
    const t = setup();
    const run = (over: Partial<CreatePosReturnCommand['input']> = {}, staff = CASHIER) =>
      t.createReturn.execute(new CreatePosReturnCommand(SALE_ID, input(over), staff));
    expect(codeOf(await run())).toBe('pos.sale_not_found');
    t.sales.returnable.set(SALE_ID, returnable({ status: 'pending' }));
    expect(codeOf(await run())).toBe('pos.sale_pending');
    t.sales.returnable.set(SALE_ID, returnable());
    expect(codeOf(await run({ reason: ' x ' }))).toBe('pos.reason_required');
    expect(codeOf(await run({ sessionId: 's-9' }))).toBe('pos.session_not_found');
    expect(codeOf(await run({}, OTHER))).toBe('pos.not_session_cashier');
    t.sales.returnable.set(SALE_ID, returnable({ registerId: 'r-2' }));
    expect(codeOf(await run())).toBe('pos.other_register');
    t.sales.returnable.set(SALE_ID, returnable({ sessionId: 's-0' }));
    expect(codeOf(await run({ kind: 'void' }))).toBe('pos.void_other_session');
    t.sales.returnable.set(SALE_ID, returnable({ createdAt: new Date('2026-11-01T15:00:00Z') }));
    expect(codeOf(await run())).toBe('pos.return_window_passed');
    t.sales.returnable.set(SALE_ID, returnable());
    expect(
      codeOf(await run({ lines: [{ salesOrderLineId: 'l-1', quantity: 3, toStatus: 'available' }] })),
    ).toBe('pos.quantity_exceeds_sold');
    expect(codeOf(await run({ refunds: [{ medium: 'cash', paymentId: null, amountCents: 5_310 }] }))).toBe(
      'pos.insufficient_cash',
    );
    t.sessions.flowsOf = { ...t.sessions.flowsOf, cashSalesCents: 10_000 };
    t.returns.failRecord = conflict('pos.sale_changed');
    expect(codeOf(await run())).toBe('pos.sale_changed');
  });
});

describe('reintentos del Cron', () => {
  it('completa lo que toca y cuenta lo que sigue pendiente', async () => {
    const t = setup();
    await t.createSale.execute(new CreatePosSaleCommand('s-1', saleInput(), CASHIER));
    t.sales.pending.set(SALE_ID, { ...t.sales.pending.get(SALE_ID)!, status: 'pending' });
    t.sales.dueIds = [SALE_ID, 'perdida'];
    t.returns.dueIds = [];
    const handler = new RunPosPendingStepsHandler(
      t.sales,
      t.returns,
      t.saleCompleter,
      t.returnCompleter,
      t.clock,
    );
    expect(await handler.execute()).toEqual({
      sales: { completed: 1, pending: 1 },
      returns: { completed: 0, pending: 0 },
    });
  });
});

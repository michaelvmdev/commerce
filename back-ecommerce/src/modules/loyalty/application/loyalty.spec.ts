import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import {
  type AccountState,
  type LedgerEntry,
  type PointsCoupon,
  type PointsMutation,
} from '../domain/ledger';
import { addMonths, LoyaltyProgram, type ProgramSettings } from '../domain/program';
import {
  AdjustPointsCommand,
  AdjustPointsHandler,
  CancelPointsCouponCommand,
  CancelPointsCouponHandler,
  GetLoyaltyProgramHandler,
  GetMyLoyaltyHandler,
  GetMyLoyaltyQuery,
  GetPointsAccountHandler,
  GetPointsAccountQuery,
  GetPointsLiabilityHandler,
  GetPointsLiabilityQuery,
  ListPointsAccountsHandler,
  ListPointsAccountsQuery,
  ListPointsTransactionsHandler,
  ListPointsTransactionsQuery,
  RedeemPointsCommand,
  RedeemPointsHandler,
  RunLoyaltyMaintenanceHandler,
  UpdateLoyaltyProgramCommand,
  UpdateLoyaltyProgramHandler,
} from './loyalty-commands';
import {
  type AccrualCandidate,
  type Actor,
  type Liability,
  type LoyaltyProgramRepository,
  type LoyaltyQueries,
  type PendingOrder,
  type PointsCodes,
  type PointsLedger,
} from './ports';

const NOW = new Date('2027-03-01T15:00:00.000Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const CUSTOMER = 'customer-1';

const SETTINGS: ProgramSettings = {
  name: 'Programa de puntos',
  isActive: true,
  pointsPerSol: '1',
  centsPerHundredPoints: 100,
  minRedeemPoints: 500,
  maxRedeemPercent: 50,
  expirationMonths: 12,
  redemptionPoints: [500, 1000],
  couponValidDays: 90,
};

const clock: Clock = { now: () => NOW };

function ids(): IdGenerator {
  let n = 0;
  return { next: () => `id-${String(++n).padStart(4, '0')}` };
}

class FakePrograms implements LoyaltyProgramRepository {
  program: LoyaltyProgram | null;
  saves = 0;
  failSave = false;

  constructor(active = true) {
    this.program = LoyaltyProgram.restore({
      id: 'program-1',
      code: 'PUNTOS',
      ...SETTINGS,
      isActive: false,
      startedAt: null,
      version: 3,
    });
    if (active) this.program.update(SETTINGS, day(-60));
  }

  get(): Promise<LoyaltyProgram | null> {
    if (this.program === null) return Promise.resolve(null);
    return Promise.resolve(LoyaltyProgram.restore({ ...this.program.snapshot() }));
  }

  save(program: LoyaltyProgram, expectedVersion: number): Promise<boolean> {
    if (this.failSave || this.program?.version !== expectedVersion) return Promise.resolve(false);
    this.saves++;
    this.program = LoyaltyProgram.restore({ ...program.snapshot(), version: expectedVersion + 1 });
    return Promise.resolve(true);
  }
}

/** Libro en memoria: aplica cada mutación como lo haría el adaptador. */
class FakeLedger implements PointsLedger {
  readonly accounts = new Map<string, AccountState>();
  readonly actors: Actor[] = [];
  takenCodes = 0;
  throwFor = new Set<string>();

  state(customerId: string): AccountState {
    return this.accounts.get(customerId) ?? { status: 'active', balance: 0, entries: [], coupons: [] };
  }

  async mutate<T>(
    customerId: string,
    actor: Actor,
    plan: (state: AccountState) => Result<{ mutation: PointsMutation; value: T }, DomainError>,
  ): Promise<Result<{ value: T; balance: number }, DomainError>> {
    await Promise.resolve();
    if (this.throwFor.has(customerId)) throw new Error('base caída');
    if (customerId === 'ghost') {
      return err(DomainError.notFound('loyalty.customer_not_found', 'El cliente no existe'));
    }
    const state = this.state(customerId);
    const planned = plan(state);
    if (!planned.ok) return planned;
    const { mutation, value } = planned.value;
    if (mutation.coupon !== null && this.takenCodes > 0) {
      this.takenCodes--;
      return err(DomainError.conflict('loyalty.coupon_code_taken', 'El código generado ya existe'));
    }
    this.actors.push(actor);
    const entries: LedgerEntry[] = mutation.entries.map((e, i) => ({
      id: e.id,
      type: e.type,
      points: e.points,
      createdAt: new Date(NOW.getTime() + state.entries.length + i),
      expiresAt: e.expiresAt,
      sourceId: e.sourceId,
      orderId: e.orderId,
      couponCodeId: e.couponCodeId,
    }));
    let coupons: PointsCoupon[] = state.coupons.map((c) =>
      c.couponCodeId === mutation.deactivateCouponCodeId ? { ...c, isActive: false } : c,
    );
    const refunded = new Set(entries.filter((e) => e.type === 'refund').map((e) => e.couponCodeId));
    coupons = coupons.map((c) => (refunded.has(c.couponCodeId) ? { ...c, refunded: true } : c));
    if (mutation.coupon !== null) {
      coupons.push({
        couponCodeId: mutation.coupon.couponCodeId,
        code: mutation.coupon.code,
        points: mutation.coupon.points,
        valueCents: mutation.coupon.valueCents,
        createdAt: NOW,
        expiresAt: mutation.coupon.expiresAt,
        usedCount: 0,
        reservedCount: 0,
        isActive: true,
        refunded: false,
      });
    }
    const balance = state.balance + entries.reduce((sum, e) => sum + e.points, 0);
    this.accounts.set(customerId, {
      status: state.status,
      balance,
      entries: [...state.entries, ...entries],
      coupons,
    });
    return ok({ value, balance });
  }
}

class FakeQueries implements LoyaltyQueries {
  pending: PendingOrder[] = [];
  accruals: AccrualCandidate[] = [];
  reverts: AccrualCandidate[] = [];
  due: string[] = [];
  expired: { customerId: string; couponCodeId: string }[] = [];
  sinceSeen: Date | null = null;

  constructor(private readonly ledger: FakeLedger) {}

  account(customerId: string) {
    return Promise.resolve(this.ledger.accounts.get(customerId) ?? null);
  }
  customer(customerId: string) {
    return Promise.resolve(
      customerId === CUSTOMER ? { customerId, email: 'ana@example.com', name: 'Ana Pérez' } : null,
    );
  }
  pendingOrders(_customerId: string, since: Date) {
    this.sinceSeen = since;
    return Promise.resolve(this.pending);
  }
  transactions() {
    return Promise.resolve({ items: [], total: 0 });
  }
  accounts() {
    return Promise.resolve({ items: [], total: 7 });
  }
  liability(): Promise<Liability> {
    return Promise.resolve({
      byType: { earn: 1000, bonus: 0, redeem: -500, refund: 0, revert: 0, expire: -100, adjust: 0 },
      outstandingPoints: 1234,
      debtPoints: 0,
      accounts: 2,
      openCouponPoints: 500,
      openCouponCents: 500,
    });
  }
  accrualCandidates() {
    return Promise.resolve(this.accruals);
  }
  revertCandidates() {
    return Promise.resolve(this.reverts);
  }
  accountsWithDueLots() {
    return Promise.resolve(this.due);
  }
  expiredCoupons() {
    return Promise.resolve(this.expired);
  }
}

const codes = (): PointsCodes => {
  let n = 0;
  return { next: () => `PTSCODE${String(++n).padStart(5, '0')}` };
};

function setup(active = true) {
  const programs = new FakePrograms(active);
  const ledger = new FakeLedger();
  const queries = new FakeQueries(ledger);
  const gen = ids();
  return { programs, ledger, queries, gen };
}

function earnFor(ledger: FakeLedger, points: number, expiresAt: Date | null = day(200)) {
  const state = ledger.state(CUSTOMER);
  ledger.accounts.set(CUSTOMER, {
    ...state,
    balance: state.balance + points,
    entries: [
      ...state.entries,
      {
        id: `lot-${state.entries.length}`,
        type: 'earn',
        points,
        createdAt: day(-30 + state.entries.length),
        expiresAt,
        sourceId: null,
        orderId: null,
        couponCodeId: null,
      },
    ],
  });
}

describe('mis puntos', () => {
  it('muestra saldo, por llegar, lo que vence y las opciones que alcanzan', async () => {
    const { programs, ledger, queries } = setup();
    earnFor(ledger, 300, day(10));
    earnFor(ledger, 400);
    queries.pending = [
      { orderId: 'o1', orderNumber: '10001', baseCents: 12_000, paidAt: day(-2) },
      { orderId: 'o2', orderNumber: '10002', baseCents: 50, paidAt: day(-1) },
    ];
    const result = await new GetMyLoyaltyHandler(programs, queries, clock).execute(
      new GetMyLoyaltyQuery(CUSTOMER),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      balance: 700,
      spendable: 700,
      debt: 0,
      expiringSoon: [{ points: 300, expiresAt: day(10) }],
      pending: { points: 120, orders: [{ orderId: 'o1', points: 120 }] },
      coupons: [],
    });
    expect(result.value.program.options.map((o) => [o.points, o.affordable])).toEqual([
      [500, true],
      [1000, false],
    ]);
    expect(queries.sinceSeen).toEqual(day(-60));
  });

  it('sin cuenta: todo en cero; sin programa activo no hay pendientes', async () => {
    const { programs, queries } = setup(false);
    const result = await new GetMyLoyaltyHandler(programs, queries, clock).execute(
      new GetMyLoyaltyQuery(CUSTOMER),
    );
    expect(result.ok && result.value).toMatchObject({ balance: 0, spendable: 0, pending: { points: 0 } });
    expect(result.ok && result.value.program.options.every((o) => !o.affordable)).toBe(true);
  });

  it('sin programa configurado: 404', async () => {
    const { programs, queries } = setup();
    programs.program = null;
    const result = await new GetMyLoyaltyHandler(programs, queries, clock).execute(
      new GetMyLoyaltyQuery(CUSTOMER),
    );
    expect(!result.ok && result.error.code).toBe('loyalty.program_not_found');
  });

  it('lista los movimientos', async () => {
    const { queries } = setup();
    expect(
      await new ListPointsTransactionsHandler(queries).execute(
        new ListPointsTransactionsQuery(CUSTOMER, 1, 20),
      ),
    ).toEqual({ items: [], total: 0 });
  });
});

describe('canje y anulación', () => {
  it('canjea por un cupón y lo anula devolviendo los puntos', async () => {
    const { programs, ledger, gen } = setup();
    earnFor(ledger, 1500);
    const redeem = new RedeemPointsHandler(programs, ledger, codes(), clock, gen);
    const result = await redeem.execute(new RedeemPointsCommand(CUSTOMER, 1000));
    expect(result).toEqual({
      ok: true,
      value: {
        balance: 500,
        coupon: {
          couponCodeId: expect.any(String),
          code: 'PTSCODE00001',
          points: 1000,
          valueCents: 1000,
          status: 'available',
          createdAt: NOW,
          expiresAt: day(90),
        },
      },
    });
    expect(ledger.actors).toEqual([{ type: 'customer', id: CUSTOMER }]);
    const couponCodeId = result.ok ? result.value.coupon.couponCodeId : '';
    const cancel = new CancelPointsCouponHandler(ledger, clock, gen);
    expect(await cancel.execute(new CancelPointsCouponCommand(CUSTOMER, couponCodeId))).toEqual({
      ok: true,
      value: { balance: 1500 },
    });
    expect(ledger.state(CUSTOMER).coupons[0]).toMatchObject({ isActive: false, refunded: true });
    const again = await cancel.execute(new CancelPointsCouponCommand(CUSTOMER, couponCodeId));
    expect(!again.ok && again.error.code).toBe('loyalty.coupon_not_cancellable');
  });

  it('reintenta con otro código si el generado ya existía', async () => {
    const { programs, ledger, gen } = setup();
    earnFor(ledger, 1500);
    ledger.takenCodes = 2;
    const result = await new RedeemPointsHandler(programs, ledger, codes(), clock, gen).execute(
      new RedeemPointsCommand(CUSTOMER, 500),
    );
    expect(result.ok && result.value.coupon.code).toBe('PTSCODE00003');
  });

  it('se rinde al tercer código repetido', async () => {
    const { programs, ledger, gen } = setup();
    earnFor(ledger, 1500);
    ledger.takenCodes = 3;
    const result = await new RedeemPointsHandler(programs, ledger, codes(), clock, gen).execute(
      new RedeemPointsCommand(CUSTOMER, 500),
    );
    expect(!result.ok && result.error.code).toBe('loyalty.coupon_code_taken');
  });

  it('rechaza sin programa o sin puntos', async () => {
    const { programs, ledger, gen } = setup();
    const redeem = new RedeemPointsHandler(programs, ledger, codes(), clock, gen);
    const poor = await redeem.execute(new RedeemPointsCommand(CUSTOMER, 500));
    expect(!poor.ok && poor.error.code).toBe('loyalty.insufficient_points');
    programs.program = null;
    const missing = await redeem.execute(new RedeemPointsCommand(CUSTOMER, 500));
    expect(!missing.ok && missing.error.code).toBe('loyalty.program_not_found');
  });
});

describe('backoffice', () => {
  it('lee y cambia el programa con su versión', async () => {
    const { programs } = setup(false);
    const detail = await new GetLoyaltyProgramHandler(programs).execute();
    expect(detail.ok && detail.value.options).toHaveLength(2);
    const update = new UpdateLoyaltyProgramHandler(programs, clock);
    const stale = await update.execute(new UpdateLoyaltyProgramCommand(SETTINGS, 2));
    expect(!stale.ok && stale.error).toMatchObject({
      code: 'loyalty.version_mismatch',
      details: { currentVersion: 3 },
    });
    const saved = await update.execute(new UpdateLoyaltyProgramCommand(SETTINGS, 3));
    expect(saved.ok && saved.value).toMatchObject({ isActive: true, startedAt: NOW, version: 4 });
    const same = await update.execute(new UpdateLoyaltyProgramCommand(SETTINGS, 4));
    expect(same.ok && same.value.version).toBe(4);
    expect(programs.saves).toBe(1);
    const invalid = await update.execute(new UpdateLoyaltyProgramCommand({ ...SETTINGS, name: 'x' }, 4));
    expect(!invalid.ok && invalid.error.code).toBe('loyalty.invalid_program');
    programs.failSave = true;
    const raced = await update.execute(
      new UpdateLoyaltyProgramCommand({ ...SETTINGS, name: 'Otro nombre' }, 4),
    );
    expect(!raced.ok && raced.error.code).toBe('loyalty.version_mismatch');
    programs.program = null;
    expect((await new GetLoyaltyProgramHandler(programs).execute()).ok).toBe(false);
    expect((await update.execute(new UpdateLoyaltyProgramCommand(SETTINGS, 4))).ok).toBe(false);
  });

  it('cuenta de un cliente con su detalle', async () => {
    const { programs, ledger, queries } = setup();
    earnFor(ledger, 250);
    const handler = new GetPointsAccountHandler(programs, queries, clock);
    const result = await handler.execute(new GetPointsAccountQuery(CUSTOMER));
    expect(result.ok && result.value).toMatchObject({
      customer: { email: 'ana@example.com' },
      status: 'active',
      balance: 250,
      spendable: 250,
    });
    const ghost = await handler.execute(new GetPointsAccountQuery('otro'));
    expect(!ghost.ok && ghost.error.code).toBe('loyalty.customer_not_found');
    programs.program = null;
    expect((await handler.execute(new GetPointsAccountQuery(CUSTOMER))).ok).toBe(false);
    expect(
      await new ListPointsAccountsHandler(queries).execute(
        new ListPointsAccountsQuery({ q: null, page: 1, pageSize: 20 }),
      ),
    ).toEqual({ items: [], total: 7 });
  });

  it('ajusta con el personal como autor', async () => {
    const { programs, ledger, gen } = setup();
    const handler = new AdjustPointsHandler(programs, ledger, clock, gen);
    expect(await handler.execute(new AdjustPointsCommand(CUSTOMER, 300, 'Compensación', 'staff-1'))).toEqual({
      ok: true,
      value: { balance: 300 },
    });
    expect(ledger.actors).toEqual([{ type: 'staff', id: 'staff-1' }]);
    const tooMuch = await handler.execute(new AdjustPointsCommand(CUSTOMER, -301, 'Corrección', 'staff-1'));
    expect(!tooMuch.ok && tooMuch.error.code).toBe('loyalty.insufficient_points');
    const ghost = await handler.execute(new AdjustPointsCommand('ghost', 10, 'Compensación', 'staff-1'));
    expect(!ghost.ok && ghost.error.code).toBe('loyalty.customer_not_found');
    programs.program = null;
    expect((await handler.execute(new AdjustPointsCommand(CUSTOMER, 1, 'Compensación', 's'))).ok).toBe(false);
  });

  it('pasivo con su valor y periodo válido', async () => {
    const { programs, queries } = setup();
    const handler = new GetPointsLiabilityHandler(programs, queries, clock);
    const result = await handler.execute(new GetPointsLiabilityQuery(day(-30), NOW));
    expect(result.ok && result.value).toMatchObject({
      outstandingPoints: 1234,
      outstandingCents: 1234,
      centsPerHundredPoints: 100,
    });
    const inverted = await handler.execute(new GetPointsLiabilityQuery(NOW, day(-1)));
    expect(!inverted.ok && inverted.error.code).toBe('loyalty.invalid_period');
    programs.program = null;
    expect((await handler.execute(new GetPointsLiabilityQuery(null, null))).ok).toBe(false);
  });
});

describe('mantenimiento diario', () => {
  it('vence, devuelve cupones vencidos, da y revierte puntos', async () => {
    const { programs, ledger, queries, gen } = setup();
    earnFor(ledger, 200, day(-1));
    queries.due = [CUSTOMER];
    // Cupón vencido de otra cuenta.
    ledger.accounts.set('customer-2', {
      status: 'active',
      balance: 0,
      entries: [
        {
          id: 'lot-a',
          type: 'earn',
          points: 500,
          createdAt: day(-100),
          expiresAt: day(100),
          sourceId: null,
          orderId: null,
          couponCodeId: null,
        },
        {
          id: 'red-a',
          type: 'redeem',
          points: -500,
          createdAt: day(-95),
          expiresAt: null,
          sourceId: 'lot-a',
          orderId: null,
          couponCodeId: 'code-a',
        },
      ],
      coupons: [
        {
          couponCodeId: 'code-a',
          code: 'PTSA',
          points: 500,
          valueCents: 500,
          createdAt: day(-95),
          expiresAt: day(-5),
          usedCount: 0,
          reservedCount: 0,
          isActive: true,
          refunded: false,
        },
      ],
    });
    queries.expired = [{ customerId: 'customer-2', couponCodeId: 'code-a' }];
    queries.accruals = [
      { customerId: CUSTOMER, orderId: 'o1', orderNumber: '10001', baseCents: 30_000 },
      { customerId: 'broken', orderId: 'o2', orderNumber: '10002', baseCents: 30_000 },
      { customerId: 'ghost', orderId: 'o3', orderNumber: '10003', baseCents: 30_000 },
    ];
    queries.reverts = [{ customerId: CUSTOMER, orderId: 'o1', orderNumber: '10001', baseCents: 10_000 }];
    ledger.throwFor.add('broken');

    const result = await new RunLoyaltyMaintenanceHandler(programs, queries, ledger, clock, gen).execute();

    expect(result).toEqual({ expiredAccounts: 1, refundedCoupons: 1, earned: 1, reverted: 1, failed: 2 });
    const mine = ledger.state(CUSTOMER);
    expect(mine.entries.slice(1).map((e) => [e.type, e.points])).toEqual([
      ['expire', -200],
      ['earn', 300],
      ['revert', -200],
    ]);
    expect(mine.balance).toBe(100);
    expect(mine.entries.slice(1).find((e) => e.type === 'earn')?.expiresAt).toEqual(addMonths(NOW, 12));
    expect(ledger.state('customer-2')).toMatchObject({ balance: 500, coupons: [{ refunded: true }] });
    expect(ledger.state('customer-2').entries[2]!.expiresAt).toEqual(day(100));
    expect(ledger.actors.every((a) => a.type === 'system')).toBe(true);
  });

  it('con el programa inactivo solo vence y devuelve', async () => {
    const { programs, ledger, queries, gen } = setup(false);
    queries.accruals = [{ customerId: CUSTOMER, orderId: 'o1', orderNumber: '1', baseCents: 30_000 }];
    queries.due = [CUSTOMER];
    const result = await new RunLoyaltyMaintenanceHandler(programs, queries, ledger, clock, gen).execute();
    expect(result).toEqual({ expiredAccounts: 0, refundedCoupons: 0, earned: 0, reverted: 0, failed: 0 });
  });
});

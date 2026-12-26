import {
  chargeDisputedV1,
  createIntegrationEvent,
  disputeResolvedV1,
  type IntegrationEvent,
  refundCompletedV1,
} from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { orderCancelled, orderPaid } from '../../../../test/support/ecommerce-orders';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type ClosingFacts, DailySalesClosing } from '../domain/daily-closing';
import { PspReceivable, type ReceivableCredit } from '../domain/psp-receivable';
import { PspSettlement } from '../domain/psp-settlement';
import {
  type ClosingFactsSource,
  type ClosingPolicy,
  type DailyClosingRepository,
  type PspReceivableRepository,
  type ReceivablesPolicy,
  type ReceivablesReadModel,
  type SettlementMatching,
  type SettlementRepository,
} from './ports';
import {
  CloseDailyClosingCommand,
  CloseDailyClosingHandler,
  DepositSettlementCommand,
  DepositSettlementHandler,
  GetDailyClosingHandler,
  GetDailyClosingQuery,
  ReceivableEvents,
  RegisterSettlementCommand,
  RegisterSettlementHandler,
  RematchSettlementCommand,
  RematchSettlementHandler,
  RunDailyClosingCommand,
  RunDailyClosingHandler,
} from './receivables-commands';
import {
  CreditMarketplaceReceivableCommand,
  CreditMarketplaceReceivableHandler,
  CreditPspChargeCommand,
  CreditPspChargeHandler,
  OpenMarketplaceReceivableCommand,
  OpenMarketplaceReceivableHandler,
} from './marketplace-receivables';
import {
  GetReceivableHandler,
  GetReceivableQuery,
  GetSettlementHandler,
  GetSettlementQuery,
  ListDailyClosingsHandler,
  ListDailyClosingsQuery,
  ListReceivablesHandler,
  ListReceivablesQuery,
  ListSettlementsHandler,
  ListSettlementsQuery,
} from './receivables-queries';

const ORDER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e001';
const EVENT_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e002';
const LINE_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e003';
const REFUND_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e004';
const NOW = new Date('2026-12-20T15:00:00.000Z');
const STAFF = {
  userId: 'u1',
  name: 'Tesorería',
  email: 't@example.com',
  amr: ['pwd'],
  pending: [],
  permissions: [],
} as unknown as AuthenticatedStaff;

const clock = { now: () => NOW };
let sequence = 0;
const ids = { next: () => `id-${++sequence}` };

const paid = (feeCents: number | null = 380) =>
  orderPaid({
    eventId: EVENT_ID,
    orderId: ORDER_ID,
    orderNumber: 1001,
    lines: [{ orderLineId: LINE_ID, variantId: null, sku: 'SKU-1', quantity: 1 }],
    paidAt: new Date('2026-12-19T15:00:00.000Z'),
    feeCents,
  }) as IntegrationEvent;

const refunded = (amountCents = 1_000, returnId: string | null = null) =>
  createIntegrationEvent(
    refundCompletedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e005', occurredAt: NOW },
    {
      refundId: REFUND_ID,
      returnId,
      orderId: ORDER_ID,
      orderNumber: 1001,
      amountCents,
      refundedAt: NOW.toISOString(),
      items: [],
      shipping: null,
      cancelsOrder: false,
    },
  ) as IntegrationEvent;

const DISPUTE_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e006';

const disputed = (amountCents = 2_000, chargeId = 'chr_test_1001') =>
  createIntegrationEvent(
    chargeDisputedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e007', occurredAt: NOW },
    {
      disputeId: DISPUTE_ID,
      orderId: ORDER_ID,
      orderNumber: 1001,
      paymentId: LINE_ID,
      provider: 'culqi',
      chargeId,
      providerDisputeId: null,
      amountCents,
      currency: 'PEN',
      reason: null,
      openedAt: NOW.toISOString(),
    },
  ) as IntegrationEvent;

const resolvedDispute = (outcome: 'won' | 'lost', chargeId = 'chr_test_1001') =>
  createIntegrationEvent(
    disputeResolvedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e008', occurredAt: NOW },
    {
      disputeId: DISPUTE_ID,
      orderId: ORDER_ID,
      orderNumber: 1001,
      provider: 'culqi',
      chargeId,
      amountCents: 2_000,
      outcome,
      resolvedAt: NOW.toISOString(),
    },
  ) as IntegrationEvent;

class FakeReceivables implements PspReceivableRepository {
  readonly byCharge = new Map<string, PspReceivable>();
  salesOrderId: string | null = 'so-1';
  createRace = false;
  creditResult: Result<boolean, DomainError> | null = null;

  findByCharge(_provider: string, chargeId: string) {
    const found = this.byCharge.get(chargeId);
    return Promise.resolve(found === undefined ? null : PspReceivable.rehydrate(found.snapshot()));
  }

  findForEcommerceOrder() {
    const [first] = this.byCharge.values();
    return Promise.resolve(first === undefined ? null : PspReceivable.rehydrate(first.snapshot()));
  }

  salesOrderIdFor() {
    return Promise.resolve(this.salesOrderId);
  }

  create(receivable: PspReceivable) {
    if (this.createRace) return Promise.resolve(false);
    this.byCharge.set(receivable.snapshot().chargeId, receivable);
    return Promise.resolve(true);
  }

  addCredit(receivable: PspReceivable, _credit: ReceivableCredit, expectedVersion: number) {
    if (this.creditResult !== null) return Promise.resolve(this.creditResult);
    receivable.persistedAs(expectedVersion + 1);
    this.byCharge.set(receivable.snapshot().chargeId, receivable);
    return Promise.resolve(ok(true));
  }
}

function setupEvents() {
  const receivables = new FakeReceivables();
  return { receivables, handler: new ReceivableEvents(receivables, ids, clock) };
}

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function errorCode<T>(result: Result<T, DomainError>): string {
  if (result.ok) throw new Error('Se esperaba un error');
  return result.error.code;
}

describe('ReceivableEvents', () => {
  it('OrderPaid crea la cuenta por cobrar del cargo; repetido = duplicate', async () => {
    const { receivables, handler } = setupEvents();
    expect(value(await handler.handle(paid()))).toBe('applied');
    const created = receivables.byCharge.get('chr_test_1001')?.snapshot();
    expect(created).toMatchObject({
      salesOrderId: 'so-1',
      estimatedFeeCents: 380,
      status: 'open',
      currency: 'PEN',
    });
    expect(created?.chargedAt.toISOString()).toBe('2026-12-19T15:00:00.000Z');
    expect(value(await handler.handle(paid()))).toBe('duplicate');
  });

  it('si otra entrega la creó a la vez, es duplicate', async () => {
    const { receivables, handler } = setupEvents();
    receivables.createRace = true;
    expect(value(await handler.handle(paid(null)))).toBe('duplicate');
  });

  it('una comisión imposible es un error de validación', async () => {
    const { handler } = setupEvents();
    expect(errorCode(await handler.handle(paid(9_999_999)))).toBe('receivables.invalid_charge');
  });

  it('RefundCompleted baja la cuenta; repetido = duplicate', async () => {
    const { receivables, handler } = setupEvents();
    await handler.handle(paid());
    expect(value(await handler.handle(refunded(1_000, LINE_ID)))).toBe('applied');
    const after = receivables.byCharge.get('chr_test_1001')?.snapshot();
    expect(after).toMatchObject({ creditedCents: 1_000, version: 1 });
    expect(after?.credits[0]).toMatchObject({ externalId: REFUND_ID, returnExternalId: LINE_ID });
    expect(value(await handler.handle(refunded()))).toBe('duplicate');
  });

  it('sin el cobro todavía → conflicto (la tienda reintenta)', async () => {
    const { handler } = setupEvents();
    expect(errorCode(await handler.handle(refunded()))).toBe('receivables.charge_not_found');
  });

  it('un reembolso mayor que el cargo es inválido y un cambio concurrente es conflicto', async () => {
    const { receivables, handler } = setupEvents();
    await handler.handle(paid());
    expect(errorCode(await handler.handle(refunded(99_999_999)))).toBe('receivables.credit_exceeds_charge');
    receivables.creditResult = err(DomainError.conflict('receivables.version_mismatch', 'cambió'));
    expect(errorCode(await handler.handle(refunded()))).toBe('receivables.version_mismatch');
    receivables.creditResult = ok(false);
    expect(value(await handler.handle(refunded()))).toBe('duplicate');
  });

  it('ChargeDisputed acredita el contracargo; ganado lo revierte, perdido lo deja; repetidos = duplicate', async () => {
    const { receivables, handler } = setupEvents();
    expect(errorCode(await handler.handle(disputed()))).toBe('receivables.charge_not_found');
    expect(errorCode(await handler.handle(resolvedDispute('won')))).toBe('receivables.charge_not_found');
    await handler.handle(paid());
    expect(errorCode(await handler.handle(resolvedDispute('won')))).toBe('receivables.chargeback_not_found');
    expect(value(await handler.handle(disputed()))).toBe('applied');
    expect(receivables.byCharge.get('chr_test_1001')?.snapshot()).toMatchObject({
      creditedCents: 2_000,
      credits: [{ kind: 'chargeback', externalId: `dispute:${DISPUTE_ID}`, amountCents: 2_000 }],
    });
    expect(value(await handler.handle(disputed()))).toBe('duplicate');
    expect(value(await handler.handle(resolvedDispute('lost')))).toBe('applied');
    expect(receivables.byCharge.get('chr_test_1001')?.snapshot().creditedCents).toBe(2_000);
    expect(value(await handler.handle(resolvedDispute('won')))).toBe('applied');
    expect(receivables.byCharge.get('chr_test_1001')?.snapshot()).toMatchObject({
      creditedCents: 0,
      credits: [{ kind: 'chargeback' }, { kind: 'reversal', amountCents: 2_000 }],
    });
    expect(value(await handler.handle(resolvedDispute('won')))).toBe('duplicate');
  });

  it('contracargo inválido, en conflicto o guardado por otra entrega', async () => {
    const { receivables, handler } = setupEvents();
    await handler.handle(paid());
    expect(errorCode(await handler.handle(disputed(99_999_999)))).toBe('receivables.credit_exceeds_charge');
    receivables.creditResult = err(DomainError.conflict('receivables.version_mismatch', 'cambió'));
    expect(errorCode(await handler.handle(disputed()))).toBe('receivables.version_mismatch');
    receivables.creditResult = ok(false);
    expect(value(await handler.handle(disputed()))).toBe('duplicate');
    receivables.creditResult = null;
    await handler.handle(disputed());
    receivables.creditResult = err(DomainError.conflict('receivables.version_mismatch', 'cambió'));
    expect(errorCode(await handler.handle(resolvedDispute('won')))).toBe('receivables.version_mismatch');
    receivables.creditResult = ok(false);
    expect(value(await handler.handle(resolvedDispute('won')))).toBe('duplicate');
  });

  it('no consume otros eventos', async () => {
    const { handler } = setupEvents();
    const cancelled = orderCancelled({
      eventId: EVENT_ID,
      orderId: ORDER_ID,
      orderNumber: 1001,
    }) as IntegrationEvent;
    expect(errorCode(await handler.handle(cancelled))).toBe('integration.unsupported_event');
  });
});

const settlementBody = {
  provider: 'culqi' as const,
  externalId: 'liq-001',
  settlementDate: '2026-12-19',
  currency: 'PEN',
  declaredNetCents: 9_552,
  items: [
    { kind: 'charge' as const, chargeId: 'chr_1', amountCents: 10_000, feeCents: 380, feeTaxCents: 68 },
  ],
};

const newSettlement = () =>
  value(
    PspSettlement.register({ id: 's-1', itemIds: ['i-1'], settlement: settlementBody, by: null, now: NOW }),
  );

class FakeMatching implements SettlementMatching {
  registered: PspSettlement | null = null;
  result: Result<PspSettlement, DomainError> | null = null;

  register(settlement: PspSettlement) {
    this.registered = settlement;
    return Promise.resolve(this.result ?? ok(settlement));
  }

  rematch() {
    return Promise.resolve(this.result ?? ok(newSettlement()));
  }
}

class FakeSettlements implements SettlementRepository {
  stored: PspSettlement | null = null;
  saveOk = true;

  findById() {
    return Promise.resolve(this.stored);
  }

  saveDeposit(settlement: PspSettlement, expectedVersion: number) {
    if (!this.saveOk) return Promise.resolve(false);
    settlement.persistedAs(expectedVersion + 1);
    return Promise.resolve(true);
  }
}

describe('liquidaciones', () => {
  it('registra y cruza; un reporte inválido no llega a guardarse', async () => {
    const matching = new FakeMatching();
    const handler = new RegisterSettlementHandler(matching, ids, clock);
    const created = value(await handler.execute(new RegisterSettlementCommand(settlementBody, STAFF)));
    expect(created).toMatchObject({ externalId: 'liq-001', netCents: 9_552, createdBy: { userId: 'u1' } });
    matching.registered = null;
    const bad = await handler.execute(
      new RegisterSettlementCommand({ ...settlementBody, declaredNetCents: 1 }, STAFF),
    );
    expect(errorCode(bad)).toBe('receivables.settlement_net_mismatch');
    expect(matching.registered).toBeNull();
    matching.result = err(DomainError.conflict('receivables.settlement_exists', 'ya'));
    expect(errorCode(await handler.execute(new RegisterSettlementCommand(settlementBody, STAFF)))).toBe(
      'receivables.settlement_exists',
    );
  });

  it('vuelve a cruzar', async () => {
    const matching = new FakeMatching();
    const handler = new RematchSettlementHandler(matching, ids);
    expect(value(await handler.execute(new RematchSettlementCommand('s-1', 0))).id).toBe('s-1');
    matching.result = err(DomainError.notFound('receivables.settlement_not_found', 'no'));
    expect(errorCode(await handler.execute(new RematchSettlementCommand('s-1', 0)))).toBe(
      'receivables.settlement_not_found',
    );
  });

  it('registra el depósito con concurrencia optimista', async () => {
    const settlements = new FakeSettlements();
    const handler = new DepositSettlementHandler(settlements, clock);
    const command = new DepositSettlementCommand('s-1', 0, new Date('2026-12-20T14:00:00.000Z'), 'OP-1');
    expect(errorCode(await handler.execute(command))).toBe('receivables.settlement_not_found');
    const settlement = newSettlement();
    value(
      settlement.match(
        new Map([
          [
            'chr_1',
            value(
              PspReceivable.fromCharge(
                'r',
                {
                  provider: 'culqi',
                  chargeId: 'chr_1',
                  salesOrderId: null,
                  currency: 'PEN',
                  amountCents: 10_000,
                  feeCents: null,
                  chargedAt: NOW,
                },
                NOW,
              ),
            ),
          ],
        ]),
        ids.next,
      ),
    );
    settlements.stored = settlement;
    expect(errorCode(await handler.execute(new DepositSettlementCommand('s-1', 5, NOW, null)))).toBe(
      'receivables.version_mismatch',
    );
    settlements.saveOk = false;
    expect(errorCode(await handler.execute(command))).toBe('receivables.version_mismatch');
    settlements.saveOk = true;
    settlements.stored = PspSettlement.rehydrate({
      ...settlement.snapshot(),
      status: 'matched',
      depositedAt: null,
    });
    expect(value(await handler.execute(command))).toMatchObject({ status: 'deposited', version: 1 });
    settlements.stored = newSettlement();
    expect(errorCode(await handler.execute(command))).toBe('receivables.settlement_has_exceptions');
  });
});

const facts = (paidOrders: ClosingFacts['paidOrders'] = []): ClosingFacts => ({
  paidOrders,
  invoicesNotAccepted: [],
  refunds: [],
  unsettledCharges: [],
  unmatchedSettlementItems: [],
  undepositedSettlements: [],
  feeMismatches: [],
  totals: {
    chargesCents: 0,
    refundsCents: 0,
    invoicesIssued: 0,
    creditNotesIssued: 0,
    settlementsNetCents: 0,
  },
});

class FakeClosings implements DailyClosingRepository {
  readonly stored = new Map<IsoDate, DailySalesClosing>();
  saveOk = true;

  find(date: IsoDate) {
    const found = this.stored.get(date);
    return Promise.resolve(found === undefined ? null : DailySalesClosing.rehydrate(found.snapshot()));
  }

  save(closing: DailySalesClosing) {
    if (!this.saveOk) return Promise.resolve(false);
    this.stored.set(closing.snapshot().date, closing);
    return Promise.resolve(true);
  }
}

class FakeFacts implements ClosingFactsSource {
  current = facts();
  asked: { date: IsoDate; policy: ClosingPolicy }[] = [];

  factsFor(date: IsoDate, policy: ClosingPolicy) {
    this.asked.push({ date, policy });
    return Promise.resolve(this.current);
  }
}

const policy: ReceivablesPolicy = {
  closingPolicy: () => Promise.resolve({ settlementDays: 7, depositDays: 3 }),
};

describe('cierre diario', () => {
  function setup() {
    const closings = new FakeClosings();
    const source = new FakeFacts();
    return {
      closings,
      source,
      run: new RunDailyClosingHandler(closings, source, policy, clock),
      close: new CloseDailyClosingHandler(closings, clock),
      get: new GetDailyClosingHandler(closings),
    };
  }

  it('sin fecha calcula ayer en Lima con los plazos vigentes', async () => {
    const { run, source } = setup();
    const closing = value(await run.execute(new RunDailyClosingCommand(null)));
    expect(closing).toMatchObject({ date: '2026-12-19', status: 'ok' });
    expect(source.asked[0]).toEqual({ date: '2026-12-19', policy: { settlementDays: 7, depositDays: 3 } });
  });

  it('no calcula días futuros', async () => {
    const { run } = setup();
    expect(errorCode(await run.execute(new RunDailyClosingCommand('2026-12-21')))).toBe(
      'receivables.invalid_closing_date',
    );
  });

  it('recalcula hasta cerrar y luego responde conflicto', async () => {
    const { run, close, get, source, closings } = setup();
    source.current = facts([{ number: 'WEB-1', totalCents: 100, hasCharge: false, hasInvoice: true }]);
    expect(value(await run.execute(new RunDailyClosingCommand('2026-12-19'))).status).toBe('exceptions');
    source.current = facts();
    expect(value(await run.execute(new RunDailyClosingCommand('2026-12-19'))).status).toBe('ok');
    expect((await get.execute(new GetDailyClosingQuery('2026-12-19')))?.status).toBe('ok');
    expect(await get.execute(new GetDailyClosingQuery('2026-12-01'))).toBeNull();
    expect(value(await close.execute(new CloseDailyClosingCommand('2026-12-19', null, STAFF)))).toMatchObject(
      {
        status: 'closed',
        closedBy: { userId: 'u1', name: 'Tesorería' },
      },
    );
    expect(errorCode(await run.execute(new RunDailyClosingCommand('2026-12-19')))).toBe(
      'receivables.closing_closed',
    );
    expect(errorCode(await close.execute(new CloseDailyClosingCommand('2026-12-19', null, STAFF)))).toBe(
      'receivables.closing_closed',
    );
    closings.saveOk = false;
    expect(errorCode(await run.execute(new RunDailyClosingCommand('2026-12-18')))).toBe(
      'receivables.closing_closed',
    );
  });

  it('cerrar un día sin calcular o que alguien cerró a la vez', async () => {
    const { run, close, closings } = setup();
    expect(errorCode(await close.execute(new CloseDailyClosingCommand('2026-12-19', null, STAFF)))).toBe(
      'receivables.closing_not_found',
    );
    await run.execute(new RunDailyClosingCommand('2026-12-19'));
    closings.saveOk = false;
    expect(errorCode(await close.execute(new CloseDailyClosingCommand('2026-12-19', null, STAFF)))).toBe(
      'receivables.closing_closed',
    );
    expect(errorCode(await close.execute(new CloseDailyClosingCommand('2026-12-20', null, STAFF)))).toBe(
      'receivables.closing_not_found',
    );
  });
});

describe('consultas', () => {
  it('delegan en el modelo de lectura', async () => {
    const page = { items: [], total: 0, page: 1, pageSize: 20 };
    const read: ReceivablesReadModel = {
      listReceivables: jest.fn().mockResolvedValue(page),
      receivable: jest.fn().mockResolvedValue(null),
      listSettlements: jest.fn().mockResolvedValue(page),
      settlement: jest.fn().mockResolvedValue(null),
      listClosings: jest.fn().mockResolvedValue(page),
    };
    const filter = { page: 1, pageSize: 20 };
    expect(
      await new ListReceivablesHandler(read).execute(
        new ListReceivablesQuery({ ...filter, status: null, q: null, outstanding: false }),
      ),
    ).toBe(page);
    expect(await new GetReceivableHandler(read).execute(new GetReceivableQuery('x'))).toBeNull();
    expect(
      await new ListSettlementsHandler(read).execute(
        new ListSettlementsQuery({ ...filter, status: null, from: null, to: null }),
      ),
    ).toBe(page);
    expect(await new GetSettlementHandler(read).execute(new GetSettlementQuery('x'))).toBeNull();
    expect(
      await new ListDailyClosingsHandler(read).execute(
        new ListDailyClosingsQuery({ ...filter, from: null, to: null }),
      ),
    ).toBe(page);
  });
});

describe('Cuenta por cobrar al marketplace', () => {
  const open = (overrides: Partial<OpenMarketplaceReceivableCommand['input']> = {}) =>
    new OpenMarketplaceReceivableCommand({
      provider: 'fal',
      externalOrderId: 'FAL-1',
      salesOrderId: 'so-1',
      currency: 'PEN',
      amountCents: 12_800,
      commissionCents: 1_200,
      chargedAt: NOW,
      ...overrides,
    });
  const make = () => {
    const receivables = new FakeReceivables();
    return {
      receivables,
      open: new OpenMarketplaceReceivableHandler(receivables, ids, clock),
      credit: new CreditMarketplaceReceivableHandler(receivables, ids),
    };
  };

  it('abre la cuenta del marketplace; repetida o en carrera = duplicate', async () => {
    const { receivables, open: handler } = make();
    expect(value(await handler.execute(open()))).toBe('applied');
    expect(receivables.byCharge.get('FAL-1')?.snapshot()).toMatchObject({
      provider: 'fal',
      salesOrderId: 'so-1',
      estimatedFeeCents: 1_200,
      status: 'open',
    });
    expect(value(await handler.execute(open()))).toBe('duplicate');
    receivables.createRace = true;
    expect(value(await handler.execute(open({ externalOrderId: 'FAL-2' })))).toBe('duplicate');
  });

  it('datos inválidos → 422', async () => {
    const { open: handler } = make();
    expect(errorCode(await handler.execute(open({ amountCents: 0 })))).toBe('receivables.invalid_charge');
  });

  it('al cancelar acredita el saldo una sola vez', async () => {
    const { receivables, open: handler, credit } = make();
    value(await handler.execute(open()));
    const cancel = new CreditMarketplaceReceivableCommand('fal', 'FAL-1', NOW);
    expect(value(await credit.execute(cancel))).toBe('applied');
    expect(receivables.byCharge.get('FAL-1')?.snapshot()).toMatchObject({ status: 'cancelled' });
    expect(value(await credit.execute(cancel))).toBe('duplicate');
  });

  it('sin saldo es duplicate; sin cuenta → 409; un conflicto al guardar se propaga', async () => {
    const { receivables, open: handler, credit } = make();
    expect(errorCode(await credit.execute(new CreditMarketplaceReceivableCommand('fal', 'X', NOW)))).toBe(
      'receivables.charge_not_found',
    );
    value(await handler.execute(open()));
    receivables.creditResult = err(DomainError.conflict('receivables.version_mismatch', 'Otro la cambió'));
    expect(errorCode(await credit.execute(new CreditMarketplaceReceivableCommand('fal', 'FAL-1', NOW)))).toBe(
      'receivables.version_mismatch',
    );
    receivables.creditResult = ok(false);
    expect(value(await credit.execute(new CreditMarketplaceReceivableCommand('fal', 'FAL-1', NOW)))).toBe(
      'duplicate',
    );
    receivables.creditResult = null;
    const paidOff = receivables.byCharge.get('FAL-1')!;
    const settled = PspReceivable.rehydrate({ ...paidOff.snapshot(), paidCents: 12_800 });
    receivables.byCharge.set('FAL-1', settled);
    expect(value(await credit.execute(new CreditMarketplaceReceivableCommand('fal', 'FAL-1', NOW)))).toBe(
      'duplicate',
    );
  });
});

describe('Devolución en caja a la cuenta del adquirente', () => {
  const refund = (overrides: Partial<CreditPspChargeCommand['input']> = {}) =>
    new CreditPspChargeCommand({
      provider: 'niubiz',
      chargeId: 'NB-1',
      externalId: 'DPOS-000001:1',
      returnExternalId: null,
      amountCents: 2_000,
      occurredAt: NOW,
      ...overrides,
    });
  const make = async () => {
    const receivables = new FakeReceivables();
    const open = new OpenMarketplaceReceivableHandler(receivables, ids, clock);
    value(
      await open.execute(
        new OpenMarketplaceReceivableCommand({
          provider: 'niubiz',
          externalOrderId: 'NB-1',
          salesOrderId: 'so-1',
          currency: 'PEN',
          amountCents: 5_000,
          commissionCents: null,
          chargedAt: NOW,
        }),
      ),
    );
    return { receivables, credit: new CreditPspChargeHandler(receivables, ids) };
  };

  it('acredita lo devuelto una vez por id externo', async () => {
    const { receivables, credit } = await make();
    expect(value(await credit.execute(refund()))).toBe('applied');
    expect(receivables.byCharge.get('NB-1')?.snapshot()).toMatchObject({ creditedCents: 2_000 });
    expect(value(await credit.execute(refund()))).toBe('duplicate');
  });

  it('sin cuenta → 409; más de lo cobrado → 422; el resultado al guardar se propaga', async () => {
    const { receivables, credit } = await make();
    expect(errorCode(await credit.execute(refund({ chargeId: 'NB-9' })))).toBe(
      'receivables.charge_not_found',
    );
    expect(errorCode(await credit.execute(refund({ externalId: 'x:1', amountCents: 9_000 })))).toBe(
      'receivables.credit_exceeds_charge',
    );
    receivables.creditResult = err(DomainError.conflict('receivables.version_mismatch', 'Otro la cambió'));
    expect(errorCode(await credit.execute(refund({ externalId: 'x:2' })))).toBe(
      'receivables.version_mismatch',
    );
    receivables.creditResult = ok(false);
    expect(value(await credit.execute(refund({ externalId: 'x:3' })))).toBe('duplicate');
  });
});

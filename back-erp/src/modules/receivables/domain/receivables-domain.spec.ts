import { type DomainError, type Result } from '@commerce/kernel';

import { type ClosingFacts, DailySalesClosing, evaluateClosing } from './daily-closing';
import { type ChargeInput, disputeExternalId, PspReceivable } from './psp-receivable';
import { PspSettlement, type SettlementInput, settlementTotals } from './psp-settlement';

const NOW = new Date('2026-12-20T15:00:00.000Z');
const STAFF = { userId: 'u1', name: 'Tesorería' };

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function errorCode<T>(result: Result<T, DomainError>): string {
  if (result.ok) throw new Error('Se esperaba un error');
  return result.error.code;
}

const charge = (overrides: Partial<ChargeInput> = {}): ChargeInput => ({
  provider: 'culqi',
  chargeId: 'chr_1',
  salesOrderId: 'so-1',
  currency: 'PEN',
  amountCents: 10_000,
  feeCents: 380,
  chargedAt: new Date('2026-12-18T15:00:00.000Z'),
  ...overrides,
});

const receivableOf = (overrides: Partial<ChargeInput> = {}) =>
  value(PspReceivable.fromCharge('r-1', charge(overrides), NOW));

let sequence = 0;
const nextId = () => `id-${++sequence}`;

describe('cuenta por cobrar a Culqi', () => {
  it('nace abierta por lo cobrado, con la comisión informada', () => {
    const r = receivableOf().snapshot();
    expect(r).toMatchObject({
      totalCents: 10_000,
      estimatedFeeCents: 380,
      balanceCents: 10_000,
      status: 'open',
      chargeSettled: false,
      version: 0,
    });
  });

  it('rechaza cargos sin id, sin monto o con comisión inválida', () => {
    expect(errorCode(PspReceivable.fromCharge('r', charge({ chargeId: ' ' }), NOW))).toBe(
      'receivables.invalid_charge',
    );
    expect(errorCode(PspReceivable.fromCharge('r', charge({ amountCents: 0 }), NOW))).toBe(
      'receivables.invalid_charge',
    );
    expect(errorCode(PspReceivable.fromCharge('r', charge({ feeCents: 20_000 }), NOW))).toBe(
      'receivables.invalid_charge',
    );
    expect(PspReceivable.fromCharge('r', charge({ feeCents: null }), NOW).ok).toBe(true);
  });

  it('un reembolso baja el saldo y no puede superar lo que queda del cargo', () => {
    const r = receivableOf();
    value(
      r.credit({
        id: 'c1',
        kind: 'refund',
        externalId: 'ref-1',
        returnExternalId: null,
        amountCents: 4_000,
        occurredAt: NOW,
      }),
    );
    expect(r.balanceCents).toBe(6_000);
    expect(r.hasCredit('refund', 'ref-1')).toBe(true);
    expect(
      errorCode(
        r.credit({
          id: 'c2',
          kind: 'refund',
          externalId: 'ref-1',
          returnExternalId: null,
          amountCents: 1,
          occurredAt: NOW,
        }),
      ),
    ).toBe('receivables.credit_exists');
    expect(
      errorCode(
        r.credit({
          id: 'c3',
          kind: 'refund',
          externalId: 'ref-2',
          returnExternalId: null,
          amountCents: 6_001,
          occurredAt: NOW,
        }),
      ),
    ).toBe('receivables.credit_exceeds_charge');
    expect(
      errorCode(
        r.credit({
          id: 'c4',
          kind: 'refund',
          externalId: 'ref-3',
          returnExternalId: null,
          amountCents: 0,
          occurredAt: NOW,
        }),
      ),
    ).toBe('receivables.invalid_credit');
  });

  it('todo reembolsado antes de liquidar queda anulada', () => {
    const r = receivableOf();
    value(
      r.credit({
        id: 'c1',
        kind: 'refund',
        externalId: 'ref',
        returnExternalId: 'ret',
        amountCents: 10_000,
        occurredAt: NOW,
      }),
    );
    expect(r.status).toBe('cancelled');
  });

  it('la liquidación paga el cargo una sola vez y por su monto', () => {
    const r = receivableOf();
    expect(errorCode(r.settleCharge(9_999))).toBe('receivables.amount_mismatch');
    value(r.settleCharge(10_000));
    expect(r.snapshot()).toMatchObject({
      paidCents: 10_000,
      balanceCents: 0,
      status: 'paid',
      chargeSettled: true,
    });
    expect(errorCode(r.settleCharge(10_000))).toBe('receivables.already_settled');
  });

  it('un reembolso posterior a la liquidación deja saldo negativo hasta que Culqi lo descuenta', () => {
    const r = receivableOf();
    value(r.settleCharge(10_000));
    expect(errorCode(r.settleDeduction(3_000))).toBe('receivables.deduction_not_credited');
    value(
      r.credit({
        id: 'c1',
        kind: 'refund',
        externalId: 'ref',
        returnExternalId: null,
        amountCents: 3_000,
        occurredAt: NOW,
      }),
    );
    expect(r.snapshot()).toMatchObject({ balanceCents: -3_000, status: 'partially_paid' });
    expect(errorCode(r.settleDeduction(0))).toBe('receivables.invalid_deduction');
    value(r.settleDeduction(3_000));
    expect(r.snapshot()).toMatchObject({ paidCents: 7_000, balanceCents: 0, status: 'paid' });
  });

  it('no descuenta más de lo liquidado', () => {
    const r = receivableOf();
    value(
      r.credit({
        id: 'c1',
        kind: 'refund',
        externalId: 'ref',
        returnExternalId: null,
        amountCents: 3_000,
        occurredAt: NOW,
      }),
    );
    expect(errorCode(r.settleDeduction(3_000))).toBe('receivables.deduction_before_charge');
  });

  it('enlaza el pedido de venta solo si no lo tenía y anota la versión guardada', () => {
    const r = receivableOf({ salesOrderId: null });
    r.linkSalesOrder('so-9');
    r.linkSalesOrder('so-10');
    r.persistedAs(3);
    expect(r.snapshot()).toMatchObject({ salesOrderId: 'so-9', version: 3 });
    expect(r.id).toBe('r-1');
  });
});

const settlementInput = (overrides: Partial<SettlementInput> = {}): SettlementInput => ({
  provider: 'culqi',
  externalId: 'liq-001',
  settlementDate: '2026-12-19',
  currency: 'PEN',
  declaredNetCents: 10_000 - 380 - 68,
  items: [{ kind: 'charge', chargeId: 'chr_1', amountCents: 10_000, feeCents: 380, feeTaxCents: 68 }],
  ...overrides,
});

const register = (overrides: Partial<SettlementInput> = {}) =>
  PspSettlement.register({
    id: 's-1',
    itemIds: ['i-1', 'i-2', 'i-3', 'i-4'],
    settlement: settlementInput(overrides),
    by: STAFF,
    now: NOW,
  });

describe('liquidación de Culqi', () => {
  it('calcula los totales y exige que el neto declarado cuadre', () => {
    const s = value(register()).snapshot();
    expect(s).toMatchObject({
      grossCents: 10_000,
      feesCents: 380,
      feesTaxCents: 68,
      netCents: 9_552,
      status: 'exception',
    });
    expect(errorCode(register({ declaredNetCents: 9_000 }))).toBe('receivables.settlement_net_mismatch');
    expect(
      settlementTotals([
        { kind: 'charge', amountCents: 5_000, feeCents: 100, feeTaxCents: 18 },
        { kind: 'refund', amountCents: 1_000, feeCents: 0, feeTaxCents: 0 },
        { kind: 'chargeback', amountCents: 500, feeCents: 0, feeTaxCents: 0 },
      ]),
    ).toEqual({
      grossCents: 5_000,
      feesCents: 100,
      feesTaxCents: 18,
      refundsCents: 1_000,
      chargebacksCents: 500,
      netCents: 3_382,
    });
  });

  it('valida el reporte: id, fecha, filas, comisiones y duplicados', () => {
    expect(errorCode(register({ externalId: ' ' }))).toBe('receivables.invalid_settlement');
    expect(errorCode(register({ settlementDate: '2026-12-25' }))).toBe('receivables.invalid_settlement');
    expect(errorCode(register({ items: [], declaredNetCents: 0 }))).toBe('receivables.invalid_settlement');
    const item = {
      kind: 'charge' as const,
      chargeId: 'chr_1',
      amountCents: 1_000,
      feeCents: 0,
      feeTaxCents: 0,
    };
    expect(errorCode(register({ items: [{ ...item, chargeId: '' }] }))).toBe(
      'receivables.invalid_settlement_item',
    );
    expect(errorCode(register({ items: [{ ...item, amountCents: 0 }] }))).toBe(
      'receivables.invalid_settlement_item',
    );
    expect(errorCode(register({ items: [{ ...item, feeCents: -1 }] }))).toBe(
      'receivables.invalid_settlement_item',
    );
    expect(errorCode(register({ items: [{ ...item, kind: 'refund', feeCents: 10 }] }))).toBe(
      'receivables.invalid_settlement_item',
    );
    expect(errorCode(register({ items: [item, item], declaredNetCents: 2_000 }))).toBe(
      'receivables.duplicate_settlement_item',
    );
    expect(errorCode(register({ items: [{ ...item, kind: 'refund' }], declaredNetCents: -1_000 }))).toBe(
      'receivables.invalid_settlement',
    );
    expect(() =>
      PspSettlement.register({ id: 's', itemIds: [], settlement: settlementInput(), by: null, now: NOW }),
    ).toThrow('Falta el id');
  });

  it('cruza cargos, reembolsos y contracargos; lo que no cruza queda como excepción', () => {
    const settled = receivableOf({ chargeId: 'chr_2', amountCents: 5_000 });
    value(settled.settleCharge(5_000));
    value(
      settled.credit({
        id: 'c',
        kind: 'refund',
        externalId: 'ref',
        returnExternalId: null,
        amountCents: 1_000,
        occurredAt: NOW,
      }),
    );
    const usd = receivableOf({ chargeId: 'chr_usd', currency: 'USD' });
    const settlement = value(
      register({
        declaredNetCents: 10_000 - 380 - 68 - 1_000 - 2_000 - 500,
        items: [
          { kind: 'refund', chargeId: 'chr_2', amountCents: 1_000, feeCents: 0, feeTaxCents: 0 },
          { kind: 'chargeback', chargeId: 'chr_1', amountCents: 2_000, feeCents: 0, feeTaxCents: 0 },
          { kind: 'charge', chargeId: 'chr_1', amountCents: 10_000, feeCents: 380, feeTaxCents: 68 },
          { kind: 'refund', chargeId: 'chr_usd', amountCents: 500, feeCents: 0, feeTaxCents: 0 },
        ],
      }),
    );
    const receivables = new Map([
      ['chr_1', receivableOf()],
      ['chr_2', settled],
      ['chr_usd', usd],
    ]);
    const outcome = value(settlement.match(receivables, nextId));
    const s = settlement.snapshot();
    expect(s.status).toBe('exception');
    expect(s.items.map((item) => [item.chargeId, item.kind, item.matched])).toEqual([
      ['chr_2', 'refund', true],
      ['chr_1', 'chargeback', true],
      ['chr_1', 'charge', true],
      ['chr_usd', 'refund', false],
    ]);
    expect(s.items[3]?.exception).toBe('El cargo está en otra moneda');
    expect(outcome.credits).toHaveLength(1);
    expect(outcome.credits[0]?.credit).toMatchObject({
      kind: 'chargeback',
      externalId: 'culqi:liq-001:chr_1',
    });
    const chr1 = outcome.touched.find((r) => r.snapshot().chargeId === 'chr_1')?.snapshot();
    expect(chr1).toMatchObject({ paidCents: 8_000, creditedCents: 2_000, balanceCents: 0, status: 'paid' });
    // Las cuentas originales no cambian: el cruce trabaja sobre copias.
    expect(receivables.get('chr_1')?.snapshot().paidCents).toBe(0);
    expect(settlement.pendingChargeIds()).toEqual(['chr_usd']);
  });

  it('una fila sin cobro o que falla guarda el motivo y se vuelve a cruzar luego', () => {
    const settlement = value(register());
    value(settlement.match(new Map(), nextId));
    expect(settlement.snapshot().items[0]?.exception).toBe('No hay un cobro registrado con ese cargo');
    value(settlement.match(new Map([['chr_1', receivableOf({ amountCents: 9_000 })]]), nextId));
    expect(settlement.snapshot().items[0]?.exception).toBe('El monto liquidado no es el del cargo');
    const outcome = value(settlement.match(new Map([['chr_1', receivableOf()]]), nextId));
    expect(outcome.touched).toHaveLength(1);
    expect(settlement.snapshot().status).toBe('matched');
  });

  it('un contracargo de un cargo sin liquidar no toca la cuenta', () => {
    const settlement = value(
      register({
        declaredNetCents: 10_000 - 2_000,
        items: [
          { kind: 'charge', chargeId: 'chr_2', amountCents: 10_000, feeCents: 0, feeTaxCents: 0 },
          { kind: 'chargeback', chargeId: 'chr_1', amountCents: 2_000, feeCents: 0, feeTaxCents: 0 },
        ],
      }),
    );
    const chr1 = receivableOf();
    const outcome = value(
      settlement.match(
        new Map([
          ['chr_1', chr1],
          ['chr_2', receivableOf({ chargeId: 'chr_2' })],
        ]),
        nextId,
      ),
    );
    expect(outcome.credits).toHaveLength(0);
    expect(outcome.touched.map((r) => r.snapshot().chargeId)).toEqual(['chr_2']);
    expect(settlement.snapshot().items[1]?.exception).toBe('Se descontó más de lo liquidado del cargo');
    expect(chr1.snapshot().creditedCents).toBe(0);
  });

  it('un contracargo que informó la tienda solo se descuenta; ganado antes de liquidar, el cargo se paga entero', () => {
    const disputed = receivableOf();
    const chargeback = {
      id: 'cb',
      kind: 'chargeback' as const,
      externalId: disputeExternalId('d-1'),
      returnExternalId: null,
      amountCents: 2_000,
      occurredAt: NOW,
    };
    value(disputed.credit(chargeback));
    expect(disputed.informedChargebackCents()).toBe(2_000);
    const settlement = value(
      register({
        declaredNetCents: 10_000 - 380 - 68 - 2_000,
        items: [
          { kind: 'charge', chargeId: 'chr_1', amountCents: 10_000, feeCents: 380, feeTaxCents: 68 },
          { kind: 'chargeback', chargeId: 'chr_1', amountCents: 2_000, feeCents: 0, feeTaxCents: 0 },
        ],
      }),
    );
    const outcome = value(settlement.match(new Map([['chr_1', disputed]]), nextId));
    expect(outcome.credits).toHaveLength(0);
    expect(outcome.touched[0]?.snapshot()).toMatchObject({
      paidCents: 8_000,
      creditedCents: 2_000,
      balanceCents: 0,
      status: 'paid',
    });

    const won = receivableOf();
    expect(errorCode(won.reverseChargeback({ id: 'rv', disputeId: 'd-1', occurredAt: NOW }))).toBe(
      'receivables.chargeback_not_found',
    );
    value(won.credit(chargeback));
    expect(value(won.reverseChargeback({ id: 'rv', disputeId: 'd-1', occurredAt: NOW }))).toMatchObject({
      kind: 'reversal',
      externalId: 'dispute:d-1',
      amountCents: 2_000,
    });
    expect(errorCode(won.reverseChargeback({ id: 'rv2', disputeId: 'd-1', occurredAt: NOW }))).toBe(
      'receivables.credit_exists',
    );
    expect(won.snapshot()).toMatchObject({ creditedCents: 0, balanceCents: 10_000, status: 'open' });
    expect(won.informedChargebackCents()).toBe(0);
    expect(() => won.credit({ ...chargeback, id: 'x', kind: 'reversal' })).toThrow();
  });

  it('el depósito exige que todo cruce y una fecha válida', () => {
    const settlement = value(register());
    const deposit = { depositedAt: new Date('2026-12-20T14:00:00.000Z'), reference: ' OP-123 ', now: NOW };
    expect(errorCode(settlement.deposit(deposit))).toBe('receivables.settlement_has_exceptions');
    value(settlement.match(new Map([['chr_1', receivableOf()]]), nextId));
    expect(
      errorCode(settlement.deposit({ ...deposit, depositedAt: new Date('2026-12-18T15:00:00.000Z') })),
    ).toBe('receivables.invalid_deposit_date');
    expect(
      errorCode(settlement.deposit({ ...deposit, depositedAt: new Date('2026-12-21T15:00:00.000Z') })),
    ).toBe('receivables.invalid_deposit_date');
    expect(errorCode(settlement.deposit({ ...deposit, reference: 'x'.repeat(81) }))).toBe(
      'receivables.invalid_deposit_reference',
    );
    value(settlement.deposit(deposit));
    expect(settlement.snapshot()).toMatchObject({ status: 'deposited', depositReference: 'OP-123' });
    expect(errorCode(settlement.deposit(deposit))).toBe('receivables.already_deposited');
    expect(errorCode(settlement.match(new Map(), nextId))).toBe('receivables.already_deposited');
    settlement.persistedAs(2);
    expect(PspSettlement.rehydrate(settlement.snapshot()).version).toBe(2);
    expect(settlement.id).toBe('s-1');
  });
});

const emptyFacts = (overrides: Partial<ClosingFacts> = {}): ClosingFacts => ({
  paidOrders: [],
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
  ...overrides,
});

describe('cierre diario de ventas', () => {
  const problems = emptyFacts({
    paidOrders: [
      { number: 'WEB-1', totalCents: 5_000, hasCharge: true, hasInvoice: true },
      { number: 'WEB-2', totalCents: 3_000, hasCharge: false, hasInvoice: false },
    ],
    invoicesNotAccepted: [{ number: 'B001-9', status: 'rejected', totalCents: 3_000 }],
    refunds: [
      { orderNumber: 'WEB-1', chargeId: 'chr_1', amountCents: 1_000, hasCreditNote: false },
      { orderNumber: null, chargeId: 'chr_x', amountCents: 500, hasCreditNote: false },
      { orderNumber: 'WEB-3', chargeId: 'chr_3', amountCents: 200, hasCreditNote: true },
    ],
    unsettledCharges: [
      { chargeId: 'chr_4', orderNumber: 'WEB-4', balanceCents: 4_000, chargedOn: '2026-12-01' },
      { chargeId: 'chr_5', orderNumber: null, balanceCents: 2_000, chargedOn: '2026-12-02' },
      { chargeId: 'chr_6', orderNumber: null, balanceCents: -300, chargedOn: '2026-12-03' },
    ],
    unmatchedSettlementItems: [
      {
        settlementExternalId: 'liq-1',
        chargeId: 'chr_9',
        kind: 'charge',
        amountCents: 900,
        exception: 'Sin cobro',
      },
    ],
    undepositedSettlements: [{ externalId: 'liq-0', settlementDate: '2026-12-10', netCents: 9_000 }],
    feeMismatches: [{ chargeId: 'chr_1', estimatedFeeCents: 380, settledFeeCents: 400 }],
    totals: {
      chargesCents: 8_000,
      refundsCents: 1_700,
      invoicesIssued: 1,
      creditNotesIssued: 1,
      settlementsNetCents: 0,
    },
  });

  it('detecta cada control del doc 15 §10', () => {
    const exceptions = evaluateClosing(problems);
    expect(exceptions.map((exception) => `${exception.check}:${exception.reference}`)).toEqual([
      'order_without_charge:WEB-2',
      'order_without_invoice:WEB-2',
      'invoice_not_accepted:B001-9',
      'refund_without_credit_note:WEB-1',
      'refund_without_credit_note:chr_x',
      'charge_not_settled:chr_4',
      'charge_not_settled:chr_5',
      'charge_not_settled:chr_6',
      'settlement_item_unmatched:liq-1 / chr_9',
      'settlement_not_deposited:liq-0',
      'fee_mismatch:chr_1',
    ]);
    expect(exceptions.find((e) => e.reference === 'chr_6')?.message).toContain('descuenta un reembolso');
    expect(exceptions.find((e) => e.reference === 'chr_4')?.message).toContain('(WEB-4)');
    expect(exceptions.find((e) => e.check === 'fee_mismatch')?.amountCents).toBe(20);
  });

  it('resume el día y cuenta las excepciones por control', () => {
    const closing = DailySalesClosing.compute('2026-12-19', problems, NOW).snapshot();
    expect(closing.status).toBe('exceptions');
    expect(closing.summary).toMatchObject({
      paidOrders: 2,
      salesCents: 8_000,
      chargesCents: 8_000,
      refundsCents: 1_700,
      exceptionsByCheck: { charge_not_settled: 3, refund_without_credit_note: 2, order_without_charge: 1 },
    });
    expect(DailySalesClosing.compute('2026-12-19', emptyFacts(), NOW).snapshot().status).toBe('ok');
  });

  it('se recalcula hasta cerrarse; con excepciones exige explicar', () => {
    const closing = DailySalesClosing.compute('2026-12-19', problems, NOW);
    expect(errorCode(closing.close({ notes: 'corto', by: STAFF, now: NOW }))).toBe(
      'receivables.closing_notes_required',
    );
    expect(errorCode(closing.close({ notes: 'x'.repeat(501), by: STAFF, now: NOW }))).toBe(
      'receivables.invalid_closing_notes',
    );
    value(closing.recompute(emptyFacts(), NOW));
    expect(closing.snapshot().status).toBe('ok');
    value(closing.close({ notes: null, by: STAFF, now: NOW }));
    expect(closing.snapshot()).toMatchObject({ status: 'closed', closedBy: STAFF, closedAt: NOW });
    expect(errorCode(closing.recompute(problems, NOW))).toBe('receivables.closing_closed');
    expect(errorCode(closing.close({ notes: null, by: STAFF, now: NOW }))).toBe('receivables.closing_closed');
  });

  it('cierra con excepciones explicadas, pero solo días que terminaron', () => {
    const today = DailySalesClosing.compute('2026-12-20', problems, NOW);
    expect(errorCode(today.close({ notes: 'Revisado con Culqi', by: STAFF, now: NOW }))).toBe(
      'receivables.closing_day_not_over',
    );
    const closing = DailySalesClosing.rehydrate(
      DailySalesClosing.compute('2026-12-19', problems, NOW).snapshot(),
    );
    value(closing.close({ notes: '  Culqi confirmó el depósito por correo  ', by: STAFF, now: NOW }));
    expect(closing.snapshot().summary.closingNotes).toBe('Culqi confirmó el depósito por correo');
  });
});

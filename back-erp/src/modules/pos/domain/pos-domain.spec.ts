import { PosRegister } from './pos-register';
import { type PaidPayment, planRefunds, planReturn, returnNumber, type SoldLine } from './pos-return';
import {
  type CatalogItem,
  checkBuyer,
  checkPayments,
  type PaymentInput,
  percentToBasisPoints,
  priceSale,
  saleNumber,
  taxIncluded,
} from './pos-sale';
import { type CashFlows, expectedCash, PosSession, sessionNumber } from './pos-session';

const NOW = new Date('2026-12-26T15:00:00Z');
const cashier = { userId: 'u-1', name: 'Ana Caja' };
const noFlows: CashFlows = { cashSalesCents: 0, cashRefundsCents: 0, payInCents: 0, payOutCents: 0 };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? 'ok' : result.error!.code);

describe('PosRegister', () => {
  const settings = { name: 'Caja 1', warehouseId: 'w-1', priceListId: null, isActive: true };

  it('crea la caja con el código en mayúsculas y sin efectivo', () => {
    const register = PosRegister.create({ id: 'r-1', code: ' mir01 ', ...settings });
    expect(register.ok && register.value.snapshot()).toMatchObject({
      code: 'MIR01',
      cashOnHandCents: 0,
      version: 0,
    });
  });

  it('rechaza código o nombre inválidos', () => {
    expect(codeOf(PosRegister.create({ id: 'r-1', code: 'M', ...settings }))).toBe('pos.invalid_register');
    expect(codeOf(PosRegister.create({ id: 'r-1', code: 'MIR-01', ...settings }))).toBe(
      'pos.invalid_register',
    );
    expect(codeOf(PosRegister.create({ id: 'r-1', code: 'MIR01', ...settings, name: 'x' }))).toBe(
      'pos.invalid_register',
    );
  });

  it('actualiza y sube la versión', () => {
    const register = PosRegister.restore({
      id: 'r-1',
      code: 'MIR01',
      ...settings,
      cashOnHandCents: 500,
      version: 3,
    });
    expect(register.update({ ...settings, name: '  Caja principal ', isActive: false }).ok).toBe(true);
    expect(register.snapshot()).toMatchObject({ name: 'Caja principal', isActive: false, version: 4 });
    expect(register.id).toBe('r-1');
    expect(codeOf(register.update({ ...settings, name: '' }))).toBe('pos.invalid_register');
    expect(register.version).toBe(4);
  });
});

describe('PosSession', () => {
  const open = (previousCashCents = 10_000) => {
    const session = PosSession.open({
      id: 's-1',
      number: sessionNumber(1),
      registerId: 'r-1',
      cashier,
      previousCashCents,
      openingFloatCents: previousCashCents,
      now: NOW,
    });
    if (!session.ok) throw new Error('no abrió');
    return session.value;
  };

  it('abre con número y valida el fondo', () => {
    expect(sessionNumber(12)).toBe('TUR-000012');
    expect(open().snapshot()).toMatchObject({
      status: 'open',
      number: 'TUR-000001',
      version: 0,
      closing: null,
    });
    expect(
      codeOf(
        PosSession.open({
          id: 's',
          number: 'TUR-000002',
          registerId: 'r',
          cashier,
          previousCashCents: 0,
          openingFloatCents: -1,
          now: NOW,
        }),
      ),
    ).toBe('pos.invalid_amount');
  });

  it('calcula lo esperado con cobros, devoluciones, ingresos y retiros', () => {
    expect(
      expectedCash(1_000, {
        cashSalesCents: 5_000,
        cashRefundsCents: 700,
        payInCents: 300,
        payOutCents: 1_200,
      }),
    ).toBe(4_400);
  });

  it('solo opera el cajero mientras está abierto', () => {
    const session = open();
    expect(session.checkOperable('u-1').ok).toBe(true);
    expect(codeOf(session.checkOperable('u-2'))).toBe('pos.not_session_cashier');
    expect([session.id, session.version]).toEqual(['s-1', 0]);
    const restored = PosSession.restore(session.snapshot());
    expect(restored.snapshot()).toEqual(session.snapshot());
  });

  it('valida los movimientos de efectivo', () => {
    const session = open(1_000);
    expect(
      session.checkCashMovement({ kind: 'pay_in', amountCents: 500, reason: '  Sencillo  ' }, noFlows),
    ).toEqual({ ok: true, value: { kind: 'pay_in', amountCents: 500, reason: 'Sencillo' } });
    expect(
      codeOf(session.checkCashMovement({ kind: 'other' as never, amountCents: 1, reason: 'abc' }, noFlows)),
    ).toBe('pos.invalid_movement');
    expect(
      codeOf(session.checkCashMovement({ kind: 'pay_in', amountCents: 0, reason: 'abc' }, noFlows)),
    ).toBe('pos.invalid_amount');
    expect(codeOf(session.checkCashMovement({ kind: 'pay_in', amountCents: 1, reason: 'ab' }, noFlows))).toBe(
      'pos.reason_required',
    );
    expect(
      codeOf(session.checkCashMovement({ kind: 'pay_out', amountCents: 1_001, reason: 'Retiro' }, noFlows)),
    ).toBe('pos.insufficient_cash');
    expect(
      session.checkCashMovement({ kind: 'pay_out', amountCents: 1_000, reason: 'Retiro' }, noFlows).ok,
    ).toBe(true);
  });

  it('cierra con arqueo ciego y registra la diferencia', () => {
    const session = open(1_000);
    const flows = { ...noFlows, cashSalesCents: 4_000 };
    const closed = session.close({
      countedCashCents: 4_900,
      depositCents: 4_000,
      notes: 'Faltan S/ 1.00: vuelto mal dado',
      closedBy: cashier,
      flows,
      toleranceCents: 0,
      now: NOW,
    });
    expect(closed.ok && closed.value).toMatchObject({
      expectedCashCents: 5_000,
      differenceCents: -100,
      depositCents: 4_000,
    });
    expect(session.snapshot()).toMatchObject({ status: 'closed', version: 1 });
    expect(codeOf(session.checkOperable('u-1'))).toBe('pos.session_closed');
    expect(
      codeOf(
        session.close({
          countedCashCents: 0,
          depositCents: 0,
          notes: null,
          closedBy: cashier,
          flows,
          toleranceCents: 0,
          now: NOW,
        }),
      ),
    ).toBe('pos.session_closed');
  });

  it('valida el cierre', () => {
    const base = {
      countedCashCents: 1_000,
      depositCents: 0,
      notes: null,
      closedBy: cashier,
      flows: noFlows,
      toleranceCents: 0,
      now: NOW,
    };
    expect(codeOf(open(1_000).close({ ...base, countedCashCents: -1 }))).toBe('pos.invalid_amount');
    expect(codeOf(open(1_000).close({ ...base, depositCents: 1_001 }))).toBe('pos.invalid_deposit');
    expect(codeOf(open(1_000).close({ ...base, notes: 'x'.repeat(501) }))).toBe('pos.invalid_notes');
    expect(codeOf(open(1_000).close({ ...base, countedCashCents: 900, notes: 'corta' }))).toBe(
      'pos.closing_notes_required',
    );
    // Dentro de la tolerancia no pide explicación; la nota vacía queda en null.
    const closed = open(1_000).close({ ...base, countedCashCents: 950, toleranceCents: 50, notes: '  ' });
    expect(closed.ok && closed.value).toMatchObject({ differenceCents: -50, notes: null });
  });
});

describe('priceSale', () => {
  const catalog = new Map<string, CatalogItem>([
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
    [
      'v-2',
      {
        variantId: 'v-2',
        sku: 'LIBRO',
        description: 'Libro',
        unitPriceCents: 4_000,
        taxCategory: 'exonerado',
        sellable: true,
      },
    ],
    [
      'v-3',
      {
        variantId: 'v-3',
        sku: 'SINPRECIO',
        description: 'X',
        unitPriceCents: null,
        taxCategory: 'gravado',
        sellable: true,
      },
    ],
    [
      'v-4',
      {
        variantId: 'v-4',
        sku: 'BAJA',
        description: 'Y',
        unitPriceCents: 100,
        taxCategory: 'gravado',
        sellable: false,
      },
    ],
  ]);
  const price = (
    lines: { variantId: string; quantity: number; discountPercent: string | null }[],
    max = 1_000,
  ) => priceSale({ lines, catalog, maxDiscountBasisPoints: max, igvBasisPoints: 1_800 });

  it('convierte porcentajes y separa el IGV incluido', () => {
    expect(percentToBasisPoints('7.5')).toBe(750);
    expect(percentToBasisPoints('10')).toBe(1_000);
    expect(percentToBasisPoints('100.01')).toBeNull();
    expect(percentToBasisPoints('abc')).toBeNull();
    expect(taxIncluded(11_800, 'gravado', 1_800)).toBe(1_800);
    expect(taxIncluded(11_800, 'exonerado', 1_800)).toBe(0);
    expect(taxIncluded(0, 'gravado', 1_800)).toBe(0);
  });

  it('precia con descuento por línea e IGV por línea', () => {
    const priced = price([
      { variantId: 'v-1', quantity: 2, discountPercent: '10' },
      { variantId: 'v-2', quantity: 1, discountPercent: null },
    ]);
    expect(priced.ok && priced.value.lines[0]).toMatchObject({
      discountCents: 1_180,
      totalCents: 10_620,
      taxCents: 1_620,
    });
    expect(priced.ok && priced.value.totals).toEqual({
      itemsSubtotalCents: 15_800,
      discountCents: 1_180,
      taxCents: 1_620,
      totalCents: 14_620,
    });
  });

  it('rechaza líneas inválidas', () => {
    expect(codeOf(price([]))).toBe('pos.invalid_lines');
    expect(
      codeOf(
        price([
          { variantId: 'v-1', quantity: 1, discountPercent: null },
          { variantId: 'v-1', quantity: 1, discountPercent: null },
        ]),
      ),
    ).toBe('pos.duplicate_line');
    expect(codeOf(price([{ variantId: 'v-1', quantity: 0, discountPercent: null }]))).toBe(
      'pos.invalid_quantity',
    );
    expect(codeOf(price([{ variantId: 'v-9', quantity: 1, discountPercent: null }]))).toBe(
      'pos.variant_not_sellable',
    );
    expect(codeOf(price([{ variantId: 'v-4', quantity: 1, discountPercent: null }]))).toBe(
      'pos.variant_not_sellable',
    );
    expect(codeOf(price([{ variantId: 'v-3', quantity: 1, discountPercent: null }]))).toBe(
      'pos.variant_without_price',
    );
    expect(codeOf(price([{ variantId: 'v-1', quantity: 1, discountPercent: 'x' }]))).toBe(
      'pos.invalid_discount',
    );
    expect(codeOf(price([{ variantId: 'v-1', quantity: 1, discountPercent: '10.5' }]))).toBe(
      'pos.discount_exceeds_policy',
    );
    expect(codeOf(price([{ variantId: 'v-1', quantity: 1, discountPercent: '100' }], 10_000))).toBe(
      'pos.invalid_discount',
    );
    expect(
      codeOf(
        priceSale({
          lines: [{ variantId: 'v-1', quantity: 10_000, discountPercent: null }],
          catalog: new Map([['v-1', { ...catalog.get('v-1')!, unitPriceCents: 50_000_000 }]]),
          maxDiscountBasisPoints: 0,
          igvBasisPoints: 1_800,
        }),
      ),
    ).toBe('pos.invalid_lines');
  });
});

describe('checkBuyer', () => {
  const buyer = {
    documentType: 'dni' as const,
    documentNumber: '12345678',
    name: ' Juan Pérez ',
    fiscalAddress: null,
    email: ' JUAN@MAIL.PE ',
    phone: '987 654 321',
  };
  const check = (over: Partial<Parameters<typeof checkBuyer>[0]>) =>
    checkBuyer({
      invoiceKind: 'boleta',
      buyer,
      totalCents: 1_000,
      identificationThresholdCents: 70_000,
      ...over,
    });

  it('boleta bajo el umbral puede ir a «CLIENTES VARIOS»', () => {
    const anonymous = check({ buyer: null });
    expect(anonymous.ok && anonymous.value).toMatchObject({ documentNumber: '00000000', anonymous: true });
    expect(codeOf(check({ buyer: null, totalCents: 70_000 }))).toBe('pos.buyer_required');
    expect(codeOf(check({ buyer: null, identificationThresholdCents: null }))).toBe('pos.buyer_required');
    expect(codeOf(check({ buyer: null, invoiceKind: 'factura' }))).toBe('pos.buyer_required');
  });

  it('normaliza al comprador identificado', () => {
    const checked = check({});
    expect(checked.ok && checked.value).toEqual({
      documentType: 'dni',
      documentNumber: '12345678',
      name: 'Juan Pérez',
      fiscalAddress: null,
      email: 'juan@mail.pe',
      phone: '987 654 321',
      anonymous: false,
    });
  });

  it('la factura exige RUC y domicilio fiscal', () => {
    expect(codeOf(check({ invoiceKind: 'factura' }))).toBe('pos.buyer_required');
    const ruc = {
      ...buyer,
      documentType: 'ruc' as const,
      documentNumber: '20100070970',
      fiscalAddress: 'Av. Lima 1',
    };
    expect(check({ invoiceKind: 'factura', buyer: ruc }).ok).toBe(true);
  });

  it('valida documento, nombre, domicilio, correo y teléfono', () => {
    expect(check({ buyer: { ...buyer, documentNumber: '123' } }).ok).toBe(false);
    expect(codeOf(check({ buyer: { ...buyer, name: 'J' } }))).toBe('pos.invalid_buyer');
    expect(codeOf(check({ buyer: { ...buyer, fiscalAddress: 'x'.repeat(251) } }))).toBe('pos.invalid_buyer');
    expect(codeOf(check({ buyer: { ...buyer, email: 'no-es-correo' } }))).toBe('pos.invalid_buyer');
    expect(codeOf(check({ buyer: { ...buyer, phone: 'abc' } }))).toBe('pos.invalid_buyer');
    expect(check({ buyer: { ...buyer, email: null, phone: '  ' } }).ok).toBe(true);
  });
});

describe('checkPayments', () => {
  const cash = (amountCents: number, tenderedCents: number | null = null): PaymentInput => ({
    medium: 'cash',
    provider: null,
    amountCents,
    tenderedCents,
    operationNumber: null,
    cardBrand: null,
    cardLast4: null,
  });
  const card = (amountCents: number, over: Partial<PaymentInput> = {}): PaymentInput => ({
    medium: 'card',
    provider: 'niubiz',
    amountCents,
    tenderedCents: null,
    operationNumber: 'OP-1',
    cardBrand: 'VISA',
    cardLast4: '4242',
    ...over,
  });

  it('acepta efectivo con vuelto más tarjeta y billetera', () => {
    const checked = checkPayments(
      [
        cash(3_000, 5_000),
        card(2_000),
        card(1_000, {
          medium: 'wallet',
          provider: 'yape',
          operationNumber: '123',
          cardBrand: null,
          cardLast4: null,
        }),
      ],
      6_000,
    );
    expect(checked.ok && checked.value.changeCents).toBe(2_000);
    expect(
      checked.ok && checked.value.payments.map((p) => [p.lineNumber, p.medium, p.tenderedCents]),
    ).toEqual([
      [1, 'cash', 5_000],
      [2, 'card', null],
      [3, 'wallet', null],
    ]);
  });

  it('rechaza pagos inválidos', () => {
    expect(codeOf(checkPayments([], 1))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([{ ...cash(1), medium: 'cheque' as never }], 1))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([cash(0)], 0))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([cash(1), cash(1)], 2))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([cash(100, 50)], 100))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([card(1, { provider: 'yape' })], 1))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([card(1, { operationNumber: ' ' })], 1))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([card(1), card(1)], 2))).toBe('pos.invalid_payment');
    expect(
      codeOf(
        checkPayments(
          [card(1, { medium: 'wallet', provider: 'plin', cardBrand: 'VISA', cardLast4: null })],
          1,
        ),
      ),
    ).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([card(1, { cardBrand: 'x'.repeat(21) })], 1))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([card(1, { cardLast4: '12a4' })], 1))).toBe('pos.invalid_payment');
    expect(codeOf(checkPayments([cash(100)], 101))).toBe('pos.payments_mismatch');
    expect(saleNumber(7)).toBe('POS-000007');
  });
});

describe('planReturn', () => {
  const sold = (over: Partial<SoldLine> = {}): SoldLine => ({
    salesOrderLineId: 'l-1',
    variantId: 'v-1',
    sku: 'POLO-M',
    quantity: 3,
    quantityReturned: 0,
    totalCents: 10_000,
    taxCents: 1_525,
    returnedAmountCents: 0,
    returnedTaxCents: 0,
    unitCostCents: 2_000,
    ...over,
  });

  it('devuelve proporcional y la última se lleva el resto', () => {
    const first = planReturn({
      kind: 'return',
      lines: [sold()],
      requested: [{ salesOrderLineId: 'l-1', quantity: 1, toStatus: 'damaged' }],
    });
    expect(first.ok && first.value).toEqual({
      amountCents: 3_333,
      lines: [
        expect.objectContaining({ quantity: 1, amountCents: 3_333, taxCents: 508, toStatus: 'damaged' }),
      ],
    });
    const last = planReturn({
      kind: 'return',
      lines: [sold({ quantityReturned: 1, returnedAmountCents: 3_333, returnedTaxCents: 508 })],
      requested: [{ salesOrderLineId: 'l-1', quantity: 2, toStatus: 'available' }],
    });
    expect(last.ok && last.value.lines[0]).toMatchObject({ amountCents: 6_667, taxCents: 1_017 });
  });

  it('la anulación devuelve todo', () => {
    const lines = [
      sold(),
      sold({ salesOrderLineId: 'l-2', variantId: 'v-2', quantity: 1, totalCents: 500, taxCents: 76 }),
    ];
    const voided = planReturn({
      kind: 'void',
      lines,
      requested: [{ salesOrderLineId: 'l-2', quantity: 1, toStatus: 'damaged' }],
    });
    expect(voided.ok && voided.value.amountCents).toBe(10_500);
    expect(voided.ok && voided.value.lines.map((l) => l.toStatus)).toEqual(['available', 'damaged']);
    expect(codeOf(planReturn({ kind: 'void', lines: [sold({ quantityReturned: 1 })], requested: [] }))).toBe(
      'pos.sale_has_returns',
    );
  });

  it('rechaza devoluciones inválidas', () => {
    const lines = [sold()];
    const plan = (
      requested: { salesOrderLineId: string; quantity: number; toStatus: 'available' | 'damaged' }[],
      l = lines,
    ) => planReturn({ kind: 'return', lines: l, requested });
    expect(codeOf(plan([]))).toBe('pos.invalid_return');
    expect(codeOf(plan([{ salesOrderLineId: 'l-9', quantity: 1, toStatus: 'available' }]))).toBe(
      'pos.invalid_return',
    );
    expect(
      codeOf(
        plan([
          { salesOrderLineId: 'l-1', quantity: 1, toStatus: 'available' },
          { salesOrderLineId: 'l-1', quantity: 1, toStatus: 'available' },
        ]),
      ),
    ).toBe('pos.invalid_return');
    expect(codeOf(plan([{ salesOrderLineId: 'l-1', quantity: 1, toStatus: 'lost' as never }]))).toBe(
      'pos.invalid_return',
    );
    expect(codeOf(plan([{ salesOrderLineId: 'l-1', quantity: 4, toStatus: 'available' }]))).toBe(
      'pos.quantity_exceeds_sold',
    );
    expect(
      codeOf(
        plan(
          [{ salesOrderLineId: 'l-1', quantity: 1, toStatus: 'available' }],
          [sold({ unitCostCents: null })],
        ),
      ),
    ).toBe('pos.cost_missing');
    expect(
      codeOf(
        plan(
          [{ salesOrderLineId: 'l-1', quantity: 1, toStatus: 'available' }],
          [sold({ quantity: 10, totalCents: 5 })],
        ),
      ),
    ).toBe('pos.invalid_return');
  });
});

describe('planRefunds', () => {
  const payments: PaidPayment[] = [
    {
      id: 'p-1',
      medium: 'cash',
      provider: null,
      operationNumber: null,
      amountCents: 3_000,
      refundedCents: 0,
    },
    {
      id: 'p-2',
      medium: 'card',
      provider: 'niubiz',
      operationNumber: 'OP-1',
      amountCents: 2_000,
      refundedCents: 500,
    },
  ];

  it('sin indicar, devuelve por los pagos en orden', () => {
    const planned = planRefunds({ amountCents: 4_000, refunds: null, payments, cashAvailableCents: 10_000 });
    expect(
      planned.ok && planned.value.map((r) => [r.lineNumber, r.medium, r.payment?.id ?? null, r.amountCents]),
    ).toEqual([
      [1, 'cash', null, 3_000],
      [2, 'card', 'p-2', 1_000],
    ]);
    expect(
      codeOf(planRefunds({ amountCents: 5_000, refunds: null, payments, cashAvailableCents: 10_000 })),
    ).toBe('pos.refunds_mismatch');
    expect(
      codeOf(planRefunds({ amountCents: 1_000, refunds: null, payments, cashAvailableCents: 999 })),
    ).toBe('pos.insufficient_cash');
  });

  it('acepta reembolsos indicados', () => {
    const planned = planRefunds({
      amountCents: 2_000,
      refunds: [
        { medium: 'card', paymentId: 'p-2', amountCents: 1_500 },
        { medium: 'cash', paymentId: null, amountCents: 500 },
      ],
      payments,
      cashAvailableCents: 500,
    });
    expect(planned.ok && planned.value.map((r) => r.amountCents)).toEqual([1_500, 500]);
  });

  it('rechaza reembolsos inválidos', () => {
    const plan = (
      refunds: { medium: 'cash' | 'card' | 'wallet'; paymentId: string | null; amountCents: number }[],
      amountCents = 100,
    ) => planRefunds({ amountCents, refunds, payments, cashAvailableCents: 10_000 });
    expect(codeOf(plan([]))).toBe('pos.invalid_refund');
    expect(codeOf(plan([{ medium: 'cash', paymentId: null, amountCents: 0 }]))).toBe('pos.invalid_refund');
    expect(codeOf(plan([{ medium: 'cash', paymentId: 'p-1', amountCents: 100 }]))).toBe('pos.invalid_refund');
    expect(codeOf(plan([{ medium: 'wallet', paymentId: 'p-2', amountCents: 100 }]))).toBe(
      'pos.invalid_refund',
    );
    expect(codeOf(plan([{ medium: 'card', paymentId: 'p-2', amountCents: 1_501 }], 1_501))).toBe(
      'pos.refund_exceeds_payment',
    );
    expect(codeOf(plan([{ medium: 'cash', paymentId: null, amountCents: 99 }]))).toBe('pos.refunds_mismatch');
    expect(returnNumber(3)).toBe('DPOS-000003');
  });
});

import {
  type AccountState,
  couponStatusOf,
  expiringSoon,
  type LedgerEntry,
  type NewEntry,
  planAccrual,
  planAdjustment,
  planCouponRefund,
  planExpirations,
  planRedeem,
  type PointsCoupon,
  replay,
  spendable,
  toLedger,
} from './ledger';
import {
  addMonths,
  formatPointsPerSol,
  LoyaltyProgram,
  minimumSubtotalFor,
  parsePointsPerSol,
  pointsFor,
  type ProgramSettings,
  valueOfPoints,
} from './program';

const NOW = new Date('2027-03-01T15:00:00.000Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

const SETTINGS: ProgramSettings = {
  name: 'Programa de puntos',
  isActive: true,
  pointsPerSol: '1',
  centsPerHundredPoints: 100,
  minRedeemPoints: 500,
  maxRedeemPercent: 50,
  expirationMonths: 12,
  redemptionPoints: [500, 1000, 2000],
  couponValidDays: 90,
};

function program(overrides: Partial<ProgramSettings> = {}): LoyaltyProgram {
  const p = LoyaltyProgram.restore({
    id: 'program-1',
    code: 'PUNTOS',
    ...SETTINGS,
    isActive: false,
    startedAt: null,
    version: 0,
  });
  const updated = p.update({ ...SETTINGS, ...overrides }, NOW);
  if (!updated.ok) throw new Error(updated.error.message);
  return p;
}

function counter(prefix = 'id') {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(3, '0')}`;
}

let seq = 0;
function entry(points: number, overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  seq++;
  return {
    id: `e-${String(seq).padStart(3, '0')}`,
    type: points > 0 ? 'earn' : 'redeem',
    points,
    createdAt: day(-100 + seq),
    expiresAt: null,
    sourceId: null,
    orderId: null,
    couponCodeId: null,
    ...overrides,
  };
}

function account(entries: LedgerEntry[], coupons: PointsCoupon[] = []): AccountState {
  return {
    status: 'active',
    balance: entries.reduce((sum, e) => sum + e.points, 0),
    entries,
    coupons,
  };
}

function coupon(overrides: Partial<PointsCoupon> = {}): PointsCoupon {
  return {
    couponCodeId: 'code-1',
    code: 'PTSAAAAAAAAA',
    points: 1000,
    valueCents: 1000,
    createdAt: day(-10),
    expiresAt: day(80),
    usedCount: 0,
    reservedCount: 0,
    isActive: true,
    refunded: false,
    ...overrides,
  };
}

const sum = (entries: readonly NewEntry[]) => entries.reduce((s, e) => s + e.points, 0);

beforeEach(() => {
  seq = 0;
});

describe('programa de puntos', () => {
  it('convierte los puntos por sol a diezmilésimas y de vuelta', () => {
    expect(parsePointsPerSol('1.5')).toBe(15_000n);
    expect(parsePointsPerSol('0.0001')).toBe(1n);
    expect(parsePointsPerSol('1.23456')).toBeNull();
    expect(parsePointsPerSol('-1')).toBeNull();
    expect(formatPointsPerSol(15_000n)).toBe('1.5');
    expect(formatPointsPerSol(20_000n)).toBe('2');
  });

  it('calcula puntos hacia abajo, valor y compra mínima', () => {
    expect(pointsFor(12_999, '1')).toBe(129);
    expect(pointsFor(10_000, '1.5')).toBe(150);
    expect(pointsFor(0, '1')).toBe(0);
    expect(pointsFor(10_000, 'x')).toBe(0);
    expect(valueOfPoints(1000, 100)).toBe(1000);
    expect(valueOfPoints(150, 33)).toBe(49);
    expect(minimumSubtotalFor(1000, 50)).toBe(2000);
    expect(minimumSubtotalFor(1000, 30)).toBe(3334);
  });

  it('suma meses sin pasarse del último día del mes', () => {
    expect(addMonths(new Date('2027-01-31T10:00:00Z'), 1).toISOString()).toBe('2027-02-28T10:00:00.000Z');
    expect(addMonths(new Date('2027-03-15T10:00:00Z'), 12).toISOString()).toBe('2028-03-15T10:00:00.000Z');
  });

  it('fija el inicio al activarse por primera vez y ordena los montos', () => {
    const p = program({ redemptionPoints: [2000, 500], pointsPerSol: '1.50' });
    expect(p.snapshot().startedAt).toEqual(NOW);
    expect(p.snapshot().redemptionPoints).toEqual([500, 2000]);
    expect(p.snapshot().pointsPerSol).toBe('1.5');
    const later = p.update({ ...SETTINGS, isActive: false }, day(5));
    expect(later).toEqual({ ok: true, value: true });
    expect(p.snapshot().startedAt).toEqual(NOW);
    expect(p.update({ ...SETTINGS, isActive: false }, day(6))).toEqual({ ok: true, value: false });
  });

  it('opciones de canje con valor y compra mínima', () => {
    expect(program().redemptionOptions()).toEqual([
      { points: 500, valueCents: 500, minimumSubtotalCents: 1000 },
      { points: 1000, valueCents: 1000, minimumSubtotalCents: 2000 },
      { points: 2000, valueCents: 2000, minimumSubtotalCents: 4000 },
    ]);
  });

  it('vence los lotes según los meses del programa (o nunca)', () => {
    expect(program().expiryFrom(NOW)).toEqual(addMonths(NOW, 12));
    expect(program({ expirationMonths: null }).expiryFrom(NOW)).toBeNull();
  });

  it.each<[Partial<ProgramSettings>, string]>([
    [{ name: 'ab' }, 'name'],
    [{ pointsPerSol: '1001' }, 'pointsPerSol'],
    [{ pointsPerSol: '0' }, 'pointsPerSol'],
    [{ centsPerHundredPoints: 0 }, 'centsPerHundredPoints'],
    [{ minRedeemPoints: 550 }, 'minRedeemPoints'],
    [{ maxRedeemPercent: 0 }, 'maxRedeemPercent'],
    [{ expirationMonths: 61 }, 'expirationMonths'],
    [{ couponValidDays: 0 }, 'couponValidDays'],
    [{ redemptionPoints: [] }, 'redemptionPoints'],
    [{ redemptionPoints: [400] }, 'redemptionPoints'],
    [{ redemptionPoints: [500, 500] }, 'redemptionPoints'],
    [{ redemptionPoints: [550] }, 'redemptionPoints'],
  ])('rechaza %j', (overrides, field) => {
    const p = program();
    const result = p.update({ ...SETTINGS, ...overrides }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('loyalty.invalid_program');
      expect(result.error.details).toEqual({ field });
    }
  });

  it('un programa inactivo puede dar 0 puntos', () => {
    expect(program().update({ ...SETTINGS, isActive: false, pointsPerSol: '0' }, NOW).ok).toBe(true);
  });
});

describe('libro de puntos', () => {
  it('consume primero el lote de origen y luego por vencimiento', () => {
    const a = entry(100, { expiresAt: day(50) });
    const b = entry(100, { expiresAt: day(10) });
    const c = entry(100);
    const debit = entry(-150, { sourceId: a.id });
    const fifoDebit = entry(-80);
    const state = replay([a, b, c, debit, fifoDebit]);
    expect(state.lots.map((l) => l.remaining)).toEqual([0, 0, 70]);
    expect(state.consumed.get(debit.id)).toEqual([
      { lotId: a.id, points: 100 },
      { lotId: b.id, points: 50 },
    ]);
    expect(state.balance).toBe(70);
    expect(state.debt).toBe(0);
  });

  it('lleva deuda si un débito no encuentra lotes y la paga el siguiente crédito', () => {
    const state = replay([entry(-50, { type: 'revert' }), entry(80)]);
    expect(state.debt).toBe(0);
    expect(state.lots[0]!.remaining).toBe(30);
    expect(spendable(replay([entry(-50, { type: 'revert' })]), NOW)).toBe(0);
  });

  it('un vencimiento solo toca su lote y nunca deja deuda', () => {
    const lot = entry(100, { expiresAt: day(-1) });
    const state = replay([lot, entry(-150, { type: 'expire', sourceId: lot.id })]);
    expect(state.debt).toBe(0);
    expect(state.lots[0]!.remaining).toBe(0);
  });

  it('solo gasta lo vigente y avisa lo que vence pronto', () => {
    const state = replay([
      entry(100, { expiresAt: day(-1) }),
      entry(200, { expiresAt: day(20) }),
      entry(50, { expiresAt: day(20) }),
      entry(300, { expiresAt: day(40) }),
      entry(10),
    ]);
    expect(spendable(state, NOW)).toBe(560);
    expect(expiringSoon(state, NOW, 30)).toEqual([{ points: 250, expiresAt: day(20) }]);
  });

  it('planea un vencimiento por lote vencido con saldo', () => {
    const vencido = entry(100, { expiresAt: day(-1) });
    const gastado = entry(100, { expiresAt: day(-2) });
    const state = account([vencido, gastado, entry(-100, { sourceId: gastado.id }), entry(50)]);
    expect(planExpirations(state, NOW, counter())).toEqual([
      {
        id: 'id-001',
        type: 'expire',
        points: -100,
        expiresAt: null,
        sourceId: vencido.id,
        orderId: null,
        couponCodeId: null,
        reason: 'Puntos vencidos',
      },
    ]);
  });

  it('estado del cupón', () => {
    expect(couponStatusOf(coupon(), NOW)).toBe('available');
    expect(couponStatusOf(coupon({ usedCount: 1 }), NOW)).toBe('used');
    expect(couponStatusOf(coupon({ reservedCount: 1 }), NOW)).toBe('reserved');
    expect(couponStatusOf(coupon({ isActive: false, refunded: true }), NOW)).toBe('cancelled');
    expect(couponStatusOf(coupon({ expiresAt: day(-1) }), NOW)).toBe('expired');
    expect(couponStatusOf(coupon({ refunded: true }), NOW)).toBe('expired');
  });

  it('convierte un movimiento nuevo en entrada del libro', () => {
    const [expire] = planExpirations(account([entry(10, { expiresAt: day(-1) })]), NOW, counter());
    expect(toLedger(expire!, NOW)).toMatchObject({ id: 'id-001', points: -10, createdAt: NOW });
  });
});

describe('canje', () => {
  it('vence lo vencido, descuenta por lote y crea el cupón', () => {
    const viejo = entry(300, { expiresAt: day(-1) });
    const pronto = entry(600, { expiresAt: day(10) });
    const tarde = entry(800, { expiresAt: day(200) });
    const result = planRedeem(
      account([viejo, pronto, tarde]),
      program(),
      { points: 1000, code: 'PTSABCDEFGHJ', now: NOW },
      counter(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { entries, coupon: created } = result.value;
    expect(entries.map((e) => [e.type, e.points, e.sourceId])).toEqual([
      ['expire', -300, viejo.id],
      ['redeem', -600, pronto.id],
      ['redeem', -400, tarde.id],
    ]);
    expect(
      entries.filter((e) => e.type === 'redeem').every((e) => e.couponCodeId === created!.couponCodeId),
    ).toBe(true);
    expect(entries[1]!.reason).toBe('Canje por cupón PTSABCDEFGHJ');
    expect(created).toEqual({
      couponCodeId: 'id-002',
      code: 'PTSABCDEFGHJ',
      points: 1000,
      valueCents: 1000,
      minimumSubtotalCents: 2000,
      expiresAt: day(90),
    });
  });

  it.each([
    [
      'programa inactivo',
      program({ isActive: false }),
      account([entry(5000)]),
      1000,
      'loyalty.program_inactive',
    ],
    ['monto fuera de las opciones', program(), account([entry(5000)]), 700, 'loyalty.invalid_redemption'],
    ['puntos insuficientes', program(), account([entry(900)]), 1000, 'loyalty.insufficient_points'],
    [
      'cuenta cerrada',
      program(),
      { ...account([entry(5000)]), status: 'closed' as const },
      1000,
      'loyalty.account_closed',
    ],
    [
      'diez cupones sin usar',
      program(),
      account(
        [entry(50_000)],
        Array.from({ length: 10 }, (_, i) => coupon({ couponCodeId: `c-${i}` })),
      ),
      500,
      'loyalty.too_many_coupons',
    ],
  ])('rechaza: %s', (_name, p, state, points, code) => {
    const result = planRedeem(state, p, { points, code: 'PTSX', now: NOW }, counter());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(code);
  });

  it('informa lo disponible si no alcanza', () => {
    const result = planRedeem(
      account([entry(900)]),
      program(),
      { points: 1000, code: 'X', now: NOW },
      counter(),
    );
    expect(!result.ok && result.error.details).toEqual({ spendable: 900 });
  });
});

describe('devolución de un cupón', () => {
  function redeemed(lotExpiry: Date | null) {
    const lot = entry(1000, { expiresAt: lotExpiry });
    const redeem = entry(-1000, { sourceId: lot.id, couponCodeId: 'code-1' });
    return [lot, redeem];
  }

  it('anulado: vuelve con el vencimiento de su lote y desactiva el código', () => {
    const result = planCouponRefund(
      account(redeemed(day(100)), [coupon()]),
      'code-1',
      'cancelled',
      NOW,
      counter(),
    );
    expect(result).toEqual({
      ok: true,
      value: {
        entries: [
          {
            id: 'id-001',
            type: 'refund',
            points: 1000,
            expiresAt: day(100),
            sourceId: null,
            orderId: null,
            couponCodeId: 'code-1',
            reason: 'Cupón PTSAAAAAAAAA anulado',
          },
        ],
        coupon: null,
        deactivateCouponCodeId: 'code-1',
      },
    });
  });

  it('vencido: dura al menos 30 días y el código queda como está', () => {
    const result = planCouponRefund(
      account(redeemed(day(5)), [coupon({ expiresAt: day(-1) })]),
      'code-1',
      'expired',
      NOW,
      counter(),
    );
    expect(result.ok && result.value.entries[0]).toMatchObject({
      expiresAt: day(30),
      reason: 'Cupón PTSAAAAAAAAA vencido sin usar',
    });
    expect(result.ok && result.value.deactivateCouponCodeId).toBeNull();
  });

  it('si el lote no vencía, lo devuelto tampoco', () => {
    const result = planCouponRefund(
      account(redeemed(null), [coupon()]),
      'code-1',
      'cancelled',
      NOW,
      counter(),
    );
    expect(result.ok && result.value.entries[0]!.expiresAt).toBeNull();
  });

  it.each([
    ['usado', coupon({ usedCount: 1 }), 'cancelled'],
    ['en un pedido', coupon({ reservedCount: 1 }), 'cancelled'],
    ['vencido (no se anula)', coupon({ expiresAt: day(-1) }), 'cancelled'],
    ['ya devuelto', coupon({ expiresAt: day(-1), refunded: true }), 'expired'],
    ['vigente (no vencido)', coupon(), 'expired'],
  ] as const)('no devuelve un cupón %s', (_name, c, reason) => {
    const result = planCouponRefund(account(redeemed(day(100)), [c]), 'code-1', reason, NOW, counter());
    expect(!result.ok && result.error.code).toBe('loyalty.coupon_not_cancellable');
  });

  it('cupón ajeno', () => {
    const result = planCouponRefund(account([]), 'code-9', 'cancelled', NOW, counter());
    expect(!result.ok && result.error.code).toBe('loyalty.coupon_not_found');
  });
});

describe('puntos de un pedido', () => {
  const input = { orderId: 'order-1', orderNumber: '10042', baseCents: 25_050, now: NOW };

  it('da los puntos una sola vez con vencimiento', () => {
    const mutation = planAccrual(account([]), program(), input, counter());
    expect(mutation.entries).toEqual([
      {
        id: 'id-001',
        type: 'earn',
        points: 250,
        expiresAt: addMonths(NOW, 12),
        sourceId: null,
        orderId: 'order-1',
        couponCodeId: null,
        reason: 'Pedido #10042',
      },
    ]);
    const earned = entry(250, { orderId: 'order-1', expiresAt: addMonths(NOW, 12) });
    expect(planAccrual(account([earned]), program(), input, counter()).entries).toEqual([]);
    expect(
      planAccrual(account([earned]), program(), { ...input, baseCents: 99_999 }, counter()).entries,
    ).toEqual([]);
  });

  it('nada si la base no da puntos o la cuenta está cerrada', () => {
    expect(planAccrual(account([]), program(), { ...input, baseCents: 50 }, counter()).entries).toEqual([]);
    expect(planAccrual({ ...account([]), status: 'closed' }, program(), input, counter()).entries).toEqual(
      [],
    );
  });

  it('revierte la diferencia primero de su lote y luego de los demás', () => {
    const other = entry(100, { type: 'bonus', expiresAt: day(5) });
    const earned = entry(250, { orderId: 'order-1', expiresAt: day(300) });
    const spent = entry(-200, { sourceId: earned.id });
    const mutation = planAccrual(
      account([other, earned, spent]),
      program(),
      { ...input, baseCents: 10_000 },
      counter(),
    );
    expect(mutation.entries.map((e) => [e.type, e.points, e.sourceId])).toEqual([
      ['revert', -50, earned.id],
      ['revert', -100, other.id],
    ]);
    expect(sum(mutation.entries)).toBe(-150);
  });

  it('no deja el saldo negativo y no repite lo ya revertido', () => {
    const earned = entry(250, { orderId: 'order-1' });
    const spent = entry(-200, { sourceId: earned.id });
    const partial = planAccrual(account([earned, spent]), program(), { ...input, baseCents: 0 }, counter());
    expect(sum(partial.entries)).toBe(-50);
    const reverted = entry(-50, { type: 'revert', sourceId: earned.id, orderId: 'order-1' });
    const again = planAccrual(
      account([earned, spent, reverted]),
      program(),
      { ...input, baseCents: 10_000 },
      counter(),
    );
    expect(again.entries).toEqual([]);
    const nothingLeft = planAccrual(
      account([earned, entry(-250, { sourceId: earned.id })]),
      program(),
      { ...input, baseCents: 0 },
      counter(),
    );
    expect(nothingLeft.entries).toEqual([]);
  });
});

describe('ajuste manual', () => {
  const now = NOW;

  it('suma un lote con el vencimiento del programa', () => {
    const result = planAdjustment(
      account([]),
      program(),
      { points: 500, reason: '  Compensación por demora  ', now },
      counter(),
    );
    expect(result.ok && result.value.entries).toEqual([
      {
        id: 'id-001',
        type: 'adjust',
        points: 500,
        expiresAt: addMonths(NOW, 12),
        sourceId: null,
        orderId: null,
        couponCodeId: null,
        reason: 'Compensación por demora',
      },
    ]);
  });

  it('resta por lote sin bajar de cero', () => {
    const a = entry(100, { expiresAt: day(10) });
    const b = entry(300);
    const result = planAdjustment(
      account([a, b]),
      program(),
      { points: -250, reason: 'Error de carga', now },
      counter(),
    );
    expect(result.ok && result.value.entries.map((e) => [e.points, e.sourceId, e.expiresAt])).toEqual([
      [-100, a.id, null],
      [-150, b.id, null],
    ]);
    const tooMuch = planAdjustment(
      account([a]),
      program(),
      { points: -101, reason: 'Error de carga', now },
      counter(),
    );
    expect(!tooMuch.ok && tooMuch.error.code).toBe('loyalty.insufficient_points');
  });

  it.each([
    [0, 'Motivo válido', 'loyalty.invalid_adjustment'],
    [1.5, 'Motivo válido', 'loyalty.invalid_adjustment'],
    [1_000_001, 'Motivo válido', 'loyalty.invalid_adjustment'],
    [10, 'abc', 'loyalty.invalid_reason'],
  ])('rechaza %d con motivo %j', (points, reason, code) => {
    const result = planAdjustment(account([]), program(), { points, reason, now }, counter());
    expect(!result.ok && result.error.code).toBe(code);
  });

  it('no ajusta una cuenta cerrada', () => {
    const result = planAdjustment(
      { ...account([]), status: 'closed' },
      program(),
      { points: 10, reason: 'Motivo válido', now },
      counter(),
    );
    expect(!result.ok && result.error.code).toBe('loyalty.account_closed');
  });
});

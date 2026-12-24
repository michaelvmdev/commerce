import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { addDays, type LoyaltyProgram, PROGRAM_LIMITS } from './program';

/**
 * Libro de puntos (doc 08 §4.2 y §8): cada movimiento es una fila inmutable de `value_transactions`
 * y el saldo es su suma. Los créditos son **lotes** con vencimiento; los débitos los consumen
 * primero de su lote de origen (`sourceId`) y, si no lo indican, por FIFO de vencimiento. Los planes
 * de esta tienda siempre indican el lote (un canje que toma de dos lotes son dos filas), así lo que
 * queda de cada lote también se calcula en SQL. La deuda (débito sin lotes) solo existe por
 * robustez: los planes nunca dejan el saldo negativo. Nada de esto se guarda: se recalcula
 * (`replay`) con todos los movimientos de la cuenta.
 */
export const ENTRY_TYPES = ['earn', 'bonus', 'redeem', 'refund', 'revert', 'expire', 'adjust'] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export interface LedgerEntry {
  readonly id: string;
  readonly type: EntryType;
  /** Positivo = crédito (lote), negativo = débito. */
  readonly points: number;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
  readonly sourceId: string | null;
  readonly orderId: string | null;
  readonly couponCodeId: string | null;
}

export interface Lot {
  readonly id: string;
  readonly type: EntryType;
  readonly points: number;
  remaining: number;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
}

export interface LedgerState {
  readonly lots: readonly Lot[];
  /** Puntos debidos (revertidos después de gastarlos). */
  readonly debt: number;
  readonly balance: number;
  /** Lotes que consumió cada débito. */
  readonly consumed: ReadonlyMap<string, readonly { lotId: string; points: number }[]>;
}

const byTime = (a: LedgerEntry, b: LedgerEntry) =>
  a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const isLive = (lot: Lot, at: Date) => lot.expiresAt === null || lot.expiresAt.getTime() > at.getTime();

/** FIFO: vence antes primero; los que no vencen al final; a igual fecha, el más antiguo. */
const fifo = (a: Lot, b: Lot) =>
  (a.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY) -
    (b.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY) || a.createdAt.getTime() - b.createdAt.getTime();

export function replay(entries: readonly LedgerEntry[]): LedgerState {
  const lots: Lot[] = [];
  const consumed = new Map<string, { lotId: string; points: number }[]>();
  let debt = 0;
  let balance = 0;
  for (const entry of [...entries].sort(byTime)) {
    balance += entry.points;
    if (entry.points > 0) {
      const paid = Math.min(debt, entry.points);
      debt -= paid;
      lots.push({
        id: entry.id,
        type: entry.type,
        points: entry.points,
        remaining: entry.points - paid,
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
      });
      continue;
    }
    let need = -entry.points;
    const taken: { lotId: string; points: number }[] = [];
    const take = (lot: Lot) => {
      const points = Math.min(lot.remaining, need);
      if (points <= 0) return;
      lot.remaining -= points;
      need -= points;
      taken.push({ lotId: lot.id, points });
    };
    const source = entry.sourceId === null ? undefined : lots.find((l) => l.id === entry.sourceId);
    if (source !== undefined) take(source);
    // Un vencimiento solo toca su lote: lo que no encuentra no es deuda.
    if (entry.type !== 'expire') {
      for (const lot of lots.filter((l) => l.remaining > 0 && isLive(l, entry.createdAt)).sort(fifo)) {
        if (need === 0) break;
        take(lot);
      }
      debt += need;
    }
    consumed.set(entry.id, taken);
  }
  return { lots, debt, balance, consumed };
}

/** Lo que se puede gastar hoy: lotes vigentes menos la deuda. */
export function spendable(state: LedgerState, now: Date): number {
  const live = state.lots.reduce((sum, lot) => sum + (isLive(lot, now) ? lot.remaining : 0), 0);
  return Math.max(0, live - state.debt);
}

/** Lotes vigentes con saldo que vencen en los próximos `days` días, por fecha. */
export function expiringSoon(
  state: LedgerState,
  now: Date,
  days: number,
): { points: number; expiresAt: Date }[] {
  const limit = addDays(now, days).getTime();
  const byDate = new Map<number, number>();
  for (const lot of state.lots) {
    if (lot.remaining <= 0 || lot.expiresAt === null || !isLive(lot, now)) continue;
    if (lot.expiresAt.getTime() > limit) continue;
    byDate.set(lot.expiresAt.getTime(), (byDate.get(lot.expiresAt.getTime()) ?? 0) + lot.remaining);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a - b)
    .map(([time, points]) => ({ points, expiresAt: new Date(time) }));
}

// ── Cuenta y cupones ─────────────────────────────────────────────────────────

export type AccountStatus = 'active' | 'frozen' | 'closed' | 'expired';

/** Cupón personal creado con un canje (código de `promotions`, con su contador de usos). */
export interface PointsCoupon {
  readonly couponCodeId: string;
  readonly code: string;
  readonly points: number;
  readonly valueCents: number;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly usedCount: number;
  readonly reservedCount: number;
  readonly isActive: boolean;
  /** Ya volvieron los puntos (vencido o anulado sin usar). */
  readonly refunded: boolean;
}

export type CouponStatus = 'available' | 'reserved' | 'used' | 'expired' | 'cancelled';

export function couponStatusOf(coupon: PointsCoupon, now: Date): CouponStatus {
  if (coupon.usedCount > 0) return 'used';
  if (coupon.reservedCount > 0) return 'reserved';
  if (!coupon.isActive) return 'cancelled';
  return coupon.refunded || coupon.expiresAt.getTime() <= now.getTime() ? 'expired' : 'available';
}

export interface AccountState {
  readonly status: AccountStatus;
  readonly balance: number;
  readonly entries: readonly LedgerEntry[];
  readonly coupons: readonly PointsCoupon[];
}

// ── Planes (puros): qué movimientos escribir ─────────────────────────────────

export interface NewEntry {
  readonly id: string;
  readonly type: EntryType;
  readonly points: number;
  readonly expiresAt: Date | null;
  readonly sourceId: string | null;
  readonly orderId: string | null;
  readonly couponCodeId: string | null;
  readonly reason: string | null;
}

export interface NewCoupon {
  readonly couponCodeId: string;
  readonly code: string;
  readonly points: number;
  readonly valueCents: number;
  readonly minimumSubtotalCents: number;
  readonly expiresAt: Date;
}

export interface PointsMutation {
  readonly entries: readonly NewEntry[];
  readonly coupon: NewCoupon | null;
  /** Código que se desactiva (anulado por el cliente). */
  readonly deactivateCouponCodeId: string | null;
}

export const NO_CHANGES: PointsMutation = { entries: [], coupon: null, deactivateCouponCodeId: null };

type Ids = () => string;

const insufficient = (available: number) =>
  DomainError.businessRule('loyalty.insufficient_points', `Tienes ${available} puntos disponibles`, {
    spendable: available,
  });

/** Toma `points` de los lotes vigentes: primero `preferred` (si sigue vivo), luego por FIFO. */
function consume(
  ledger: LedgerState,
  points: number,
  now: Date,
  preferred: string | null,
): { lotId: string; points: number }[] {
  const live = ledger.lots.filter((l) => l.remaining > 0 && isLive(l, now)).sort(fifo);
  const ordered =
    preferred === null
      ? live
      : [...live.filter((l) => l.id === preferred), ...live.filter((l) => l.id !== preferred)];
  const taken: { lotId: string; points: number }[] = [];
  let need = points;
  for (const lot of ordered) {
    if (need === 0) break;
    const amount = Math.min(lot.remaining, need);
    taken.push({ lotId: lot.id, points: amount });
    need -= amount;
  }
  return taken;
}

/** Vencimiento de los lotes ya vencidos con saldo (un movimiento por lote). */
export function planExpirations(state: AccountState, now: Date, ids: Ids): NewEntry[] {
  return replay(state.entries)
    .lots.filter((lot) => lot.remaining > 0 && !isLive(lot, now))
    .map((lot) => ({
      id: ids(),
      type: 'expire' as const,
      points: -lot.remaining,
      expiresAt: null,
      sourceId: lot.id,
      orderId: null,
      couponCodeId: null,
      reason: 'Puntos vencidos',
    }));
}

const ensureActive = (state: AccountState): DomainError | null =>
  state.status === 'active'
    ? null
    : DomainError.conflict('loyalty.account_closed', 'La cuenta de puntos está cerrada');

/** El libro después de vencer lo vencido (para gastar solo lo vigente). */
function afterExpirations(state: AccountState, now: Date, ids: Ids) {
  const expirations = planExpirations(state, now, ids);
  const ledger = replay([...state.entries, ...expirations.map((e) => toLedger(e, now))]);
  return { expirations, ledger };
}

export interface RedeemInput {
  readonly points: number;
  readonly code: string;
  readonly now: Date;
}

/**
 * Canje: descuenta los puntos (FIFO, un movimiento por lote consumido) y crea un cupón personal
 * por su valor.
 */
export function planRedeem(
  state: AccountState,
  program: LoyaltyProgram,
  input: RedeemInput,
  ids: Ids,
): Result<PointsMutation, DomainError> {
  if (!program.isActive) {
    return err(DomainError.conflict('loyalty.program_inactive', 'El programa de puntos no está activo'));
  }
  const closed = ensureActive(state);
  if (closed !== null) return err(closed);
  const option = program.redemptionOptions().find((o) => o.points === input.points);
  if (option === undefined) {
    return err(
      DomainError.validation('loyalty.invalid_redemption', 'Elige uno de los montos de canje', {
        field: 'points',
        options: program.redemptionOptions().map((o) => o.points),
      }),
    );
  }
  const open = state.coupons.filter((c) => couponStatusOf(c, input.now) === 'available').length;
  if (open >= PROGRAM_LIMITS.openCoupons) {
    return err(
      DomainError.conflict(
        'loyalty.too_many_coupons',
        `Ya tienes ${open} cupones de puntos sin usar: usa o anula alguno`,
      ),
    );
  }
  const { expirations, ledger } = afterExpirations(state, input.now, ids);
  const available = spendable(ledger, input.now);
  if (available < input.points) return err(insufficient(available));
  const couponCodeId = ids();
  return ok({
    entries: [
      ...expirations,
      ...consume(ledger, input.points, input.now, null).map((taken) => ({
        id: ids(),
        type: 'redeem' as const,
        points: -taken.points,
        expiresAt: null,
        sourceId: taken.lotId,
        orderId: null,
        couponCodeId,
        reason: `Canje por cupón ${input.code}`,
      })),
    ],
    coupon: {
      couponCodeId,
      code: input.code,
      points: input.points,
      valueCents: option.valueCents,
      minimumSubtotalCents: option.minimumSubtotalCents,
      expiresAt: addDays(input.now, program.snapshot().couponValidDays),
    },
    deactivateCouponCodeId: null,
  });
}

/**
 * Devuelve los puntos de un cupón sin usar (anulado por el cliente o vencido). El lote nuevo vence
 * cuando vencía el primero de los lotes que consumió el canje, pero al menos en 30 días.
 */
export function planCouponRefund(
  state: AccountState,
  couponCodeId: string,
  reason: 'cancelled' | 'expired',
  now: Date,
  ids: Ids,
): Result<PointsMutation, DomainError> {
  const coupon = state.coupons.find((c) => c.couponCodeId === couponCodeId);
  if (coupon === undefined) {
    return err(DomainError.notFound('loyalty.coupon_not_found', 'El cupón no existe'));
  }
  const status = couponStatusOf(coupon, now);
  const refundable = reason === 'expired' ? status === 'expired' && !coupon.refunded : status === 'available';
  if (!refundable) {
    return err(
      DomainError.conflict(
        'loyalty.coupon_not_cancellable',
        'Solo se anula un cupón vigente que no se usó ni está en un pedido',
        { status },
      ),
    );
  }
  const lots = new Map(replay(state.entries).lots.map((lot) => [lot.id, lot]));
  const expiries = state.entries
    .filter((e) => e.type === 'redeem' && e.couponCodeId === couponCodeId)
    .map((e) => (e.sourceId === null ? null : (lots.get(e.sourceId)?.expiresAt ?? null)));
  const earliest =
    expiries.length === 0 || expiries.some((e) => e === null)
      ? null
      : Math.min(...expiries.map((e) => e!.getTime()));
  const floor = addDays(now, PROGRAM_LIMITS.refundMinDays).getTime();
  return ok({
    entries: [
      {
        id: ids(),
        type: 'refund',
        points: coupon.points,
        expiresAt: earliest === null ? null : new Date(Math.max(earliest, floor)),
        sourceId: null,
        orderId: null,
        couponCodeId,
        reason:
          reason === 'expired' ? `Cupón ${coupon.code} vencido sin usar` : `Cupón ${coupon.code} anulado`,
      },
    ],
    coupon: null,
    deactivateCouponCodeId: reason === 'cancelled' ? couponCodeId : null,
  });
}

export interface AccrualInput {
  readonly orderId: string;
  readonly orderNumber: string;
  /** Lo pagado en productos, menos lo devuelto y los contracargos perdidos (céntimos). */
  readonly baseCents: number;
  readonly now: Date;
}

/**
 * Puntos de un pedido cerrado: la primera vez, `earn` por lo pagado; después, si se devolvió
 * dinero, `revert` por la diferencia, primero de su propio lote y luego de los demás. **El saldo
 * nunca queda negativo**: si ya se gastaron, se revierte lo que haya y el resto se condona (si no
 * queda nada, el Cron vuelve a intentarlo mientras el reembolso tenga menos de 90 días). Nunca
 * vuelve a sumar.
 */
export function planAccrual(
  state: AccountState,
  program: LoyaltyProgram,
  input: AccrualInput,
  ids: Ids,
): PointsMutation {
  if (state.status !== 'active') return NO_CHANGES;
  const own = state.entries.filter(
    (e) => e.orderId === input.orderId && (e.type === 'earn' || e.type === 'revert'),
  );
  const earn = own.find((e) => e.type === 'earn');
  const target = program.pointsFor(input.baseCents);
  if (earn === undefined) {
    if (target <= 0) return NO_CHANGES;
    return {
      ...NO_CHANGES,
      entries: [
        {
          id: ids(),
          type: 'earn',
          points: target,
          expiresAt: program.expiryFrom(input.now),
          sourceId: null,
          orderId: input.orderId,
          couponCodeId: null,
          reason: `Pedido #${input.orderNumber}`,
        },
      ],
    };
  }
  const current = own.reduce((sum, e) => sum + e.points, 0);
  if (target >= current) return NO_CHANGES;
  const ledger = replay(state.entries);
  const wanted = Math.min(current - target, spendable(ledger, input.now));
  if (wanted <= 0) return NO_CHANGES;
  return {
    ...NO_CHANGES,
    entries: consume(ledger, wanted, input.now, earn.id).map((taken) => ({
      id: ids(),
      type: 'revert' as const,
      points: -taken.points,
      expiresAt: null,
      sourceId: taken.lotId,
      orderId: input.orderId,
      couponCodeId: null,
      reason: `Devolución del pedido #${input.orderNumber}`,
    })),
  };
}

export const ADJUSTMENT_LIMITS = { points: 1_000_000, reason: { min: 5, max: 250 } } as const;

/** Ajuste manual del personal con motivo; un débito no deja la cuenta por debajo de cero. */
export function planAdjustment(
  state: AccountState,
  program: LoyaltyProgram,
  input: { points: number; reason: string; now: Date },
  ids: Ids,
): Result<PointsMutation, DomainError> {
  const closed = ensureActive(state);
  if (closed !== null) return err(closed);
  if (
    !Number.isInteger(input.points) ||
    input.points === 0 ||
    Math.abs(input.points) > ADJUSTMENT_LIMITS.points
  ) {
    return err(
      DomainError.validation(
        'loyalty.invalid_adjustment',
        'El ajuste va de −1 000 000 a 1 000 000 puntos, sin 0',
        { field: 'points' },
      ),
    );
  }
  const reason = input.reason.trim();
  if (reason.length < ADJUSTMENT_LIMITS.reason.min || reason.length > ADJUSTMENT_LIMITS.reason.max) {
    return err(
      DomainError.validation('loyalty.invalid_reason', 'El motivo usa de 5 a 250 caracteres', {
        field: 'reason',
      }),
    );
  }
  const { expirations, ledger } = afterExpirations(state, input.now, ids);
  const entry = (points: number, sourceId: string | null): NewEntry => ({
    id: ids(),
    type: 'adjust',
    points,
    expiresAt: points > 0 ? program.expiryFrom(input.now) : null,
    sourceId,
    orderId: null,
    couponCodeId: null,
    reason,
  });
  if (input.points > 0) return ok({ ...NO_CHANGES, entries: [...expirations, entry(input.points, null)] });
  const available = spendable(ledger, input.now);
  if (available < -input.points) return err(insufficient(available));
  return ok({
    ...NO_CHANGES,
    entries: [
      ...expirations,
      ...consume(ledger, -input.points, input.now, null).map((t) => entry(-t.points, t.lotId)),
    ],
  });
}

/** Movimiento nuevo como entrada del libro (para recalcular antes de guardarlo). */
export const toLedger = (entry: NewEntry, at: Date): LedgerEntry => ({
  id: entry.id,
  type: entry.type,
  points: entry.points,
  createdAt: at,
  expiresAt: entry.expiresAt,
  sourceId: entry.sourceId,
  orderId: entry.orderId,
  couponCodeId: entry.couponCodeId,
});

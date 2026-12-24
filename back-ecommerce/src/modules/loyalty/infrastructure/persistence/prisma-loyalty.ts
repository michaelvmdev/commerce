import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { type Prisma } from '../../../../generated/prisma/client';
import { CLOCK, ID_GENERATOR } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type AccountState,
  type AccountStatus,
  ENTRY_TYPES,
  type EntryType,
  type LedgerEntry,
  type NewCoupon,
  type PointsCoupon,
  type PointsMutation,
} from '../../domain/ledger';
import { LoyaltyProgram } from '../../domain/program';
import {
  type AccountFilter,
  type AccountSummary,
  type AccrualCandidate,
  type Actor,
  type CustomerRef,
  type Liability,
  type LoyaltyProgramRepository,
  type LoyaltyQueries,
  type PendingOrder,
  type PointsCodes,
  type PointsLedger,
  type TransactionView,
} from '../../application/ports';

const PROGRAM_CODE = 'PUNTOS';
/** Las promociones del canje no vencen en la práctica (el cupón lleva su propio vencimiento). */
const MANAGED_PROMOTION_YEARS = 50;
/** Ventana en que una devolución de dinero todavía revierte puntos. */
const REVERT_WINDOW_DAYS = 90;

type Db = PrismaService | Prisma.TransactionClient;

const num = (value: bigint | number | null): number => (value === null ? 0 : Number(value));

// ── Programa ─────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaLoyaltyProgramRepository implements LoyaltyProgramRepository {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<LoyaltyProgram | null> {
    const row = await this.prisma.loyaltyProgram.findUnique({ where: { code: PROGRAM_CODE } });
    if (row === null) return null;
    return LoyaltyProgram.restore({
      id: row.id,
      code: row.code,
      name: row.name,
      isActive: row.isActive,
      pointsPerSol: row.pointsPerSol.toString(),
      centsPerHundredPoints: row.centsPerHundredPoints,
      minRedeemPoints: row.minRedeemPoints,
      maxRedeemPercent: row.maxRedeemPercent,
      expirationMonths: row.expirationMonths,
      redemptionPoints: [...row.redemptionPoints].sort((a, b) => a - b),
      couponValidDays: row.couponValidDays,
      startedAt: row.startedAt,
      version: row.version,
    });
  }

  async save(program: LoyaltyProgram, expectedVersion: number): Promise<boolean> {
    const p = program.snapshot();
    const { count } = await this.prisma.loyaltyProgram.updateMany({
      where: { id: p.id, version: expectedVersion },
      data: {
        name: p.name,
        isActive: p.isActive,
        pointsPerSol: p.pointsPerSol,
        centsPerHundredPoints: p.centsPerHundredPoints,
        minRedeemPoints: p.minRedeemPoints,
        maxRedeemPercent: p.maxRedeemPercent,
        expirationMonths: p.expirationMonths,
        redemptionPoints: [...p.redemptionPoints],
        couponValidDays: p.couponValidDays,
        startedAt: p.startedAt,
        version: { increment: 1 },
      },
    });
    return count === 1;
  }
}

// ── Lectura de la cuenta ─────────────────────────────────────────────────────

interface EntryRow {
  id: string;
  type: EntryType;
  amount: bigint;
  created_at: Date;
  expires_at: Date | null;
  source_transaction_id: string | null;
  order_id: string | null;
  coupon_code_id: string | null;
}

interface CouponRow {
  id: string;
  code: string;
  points: bigint;
  value_cents: bigint | null;
  created_at: Date;
  expires_at: Date | null;
  used_count: number;
  reserved_count: number;
  is_active: boolean;
  refunded: boolean;
}

async function loadState(
  db: Db,
  account: { id: string; balance: bigint; status: AccountStatus },
  lock: boolean,
): Promise<AccountState> {
  const entries = await db.$queryRaw<EntryRow[]>`
    SELECT id, type::text AS type, amount, created_at, expires_at, source_transaction_id, order_id, coupon_code_id
      FROM value_transactions
     WHERE account_id = ${account.id}::uuid
     ORDER BY created_at, id`;
  const couponSql = `
    SELECT cc.id, cc.code, r.points, (pa.params->>'amountCents')::bigint AS value_cents,
           cc.created_at, cc.expires_at, cc.used_count, cc.reserved_count, cc.is_active,
           EXISTS (SELECT 1 FROM value_transactions f
                    WHERE f.coupon_code_id = cc.id AND f.type = 'refund') AS refunded
      FROM (SELECT coupon_code_id, -sum(amount) AS points
              FROM value_transactions
             WHERE account_id = $1::uuid AND type = 'redeem' AND coupon_code_id IS NOT NULL
             GROUP BY coupon_code_id) r
      JOIN coupon_codes cc ON cc.id = r.coupon_code_id
      JOIN coupons c ON c.id = cc.coupon_id
      LEFT JOIN promotion_actions pa ON pa.promotion_id = c.promotion_id AND pa.position = 0
     ORDER BY cc.created_at${lock ? ' FOR UPDATE OF cc' : ''}`;
  const coupons = await db.$queryRawUnsafe<CouponRow[]>(couponSql, account.id);
  return {
    status: account.status,
    balance: Number(account.balance),
    entries: entries.map((e): LedgerEntry => ({
      id: e.id,
      type: e.type,
      points: Number(e.amount),
      createdAt: e.created_at,
      expiresAt: e.expires_at,
      sourceId: e.source_transaction_id,
      orderId: e.order_id,
      couponCodeId: e.coupon_code_id,
    })),
    coupons: coupons.map((c): PointsCoupon => ({
      couponCodeId: c.id,
      code: c.code,
      points: Number(c.points),
      valueCents: num(c.value_cents),
      createdAt: c.created_at,
      expiresAt: c.expires_at ?? c.created_at,
      usedCount: c.used_count,
      reservedCount: c.reserved_count,
      isActive: c.is_active,
      refunded: c.refunded,
    })),
  };
}

const customerNotFound = () => DomainError.notFound('loyalty.customer_not_found', 'El cliente no existe');

// ── Escritura ────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaPointsLedger implements PointsLedger {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  mutate<T>(
    customerId: string,
    actor: Actor,
    plan: (state: AccountState) => Result<{ mutation: PointsMutation; value: T }, DomainError>,
  ): Promise<Result<{ value: T; balance: number }, DomainError>> {
    return this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({ where: { id: customerId }, select: { status: true } });
      if (customer === null || customer.status === 'anonymized') return err(customerNotFound());
      await tx.$executeRaw`
        INSERT INTO value_accounts (id, type, customer_id, unit)
        VALUES (${this.ids.next()}::uuid, 'loyalty_points', ${customerId}::uuid, 'PTS')
        ON CONFLICT (customer_id, type) WHERE (type <> 'gift_card' AND customer_id IS NOT NULL) DO NOTHING`;
      const [account] = await tx.$queryRaw<{ id: string; balance: bigint; status: AccountStatus }[]>`
        SELECT id, balance, status::text AS status
          FROM value_accounts
         WHERE customer_id = ${customerId}::uuid AND type = 'loyalty_points'
         FOR UPDATE`;
      const state = await loadState(tx, account!, true);
      const planned = plan(state);
      if (!planned.ok) return planned;
      const { mutation, value } = planned.value;
      if (mutation.entries.length === 0) return ok({ value, balance: state.balance });
      const now = this.clock.now();
      if (mutation.coupon !== null) {
        const created = await this.createCoupon(tx, customerId, mutation.coupon, now);
        if (!created.ok) return created;
      }
      if (mutation.deactivateCouponCodeId !== null) {
        const { count } = await tx.couponCode.updateMany({
          where: {
            id: mutation.deactivateCouponCodeId,
            customerId,
            usedCount: 0,
            reservedCount: 0,
            isActive: true,
          },
          data: { isActive: false },
        });
        if (count !== 1) {
          return err(
            DomainError.conflict('loyalty.coupon_not_cancellable', 'El cupón ya se usó o está en un pedido'),
          );
        }
      }
      let balance = state.balance;
      const rows = mutation.entries.map((entry, index) => {
        balance += entry.points;
        return {
          id: entry.id,
          accountId: account!.id,
          type: entry.type,
          amount: BigInt(entry.points),
          balanceAfter: BigInt(balance),
          expiresAt: entry.expiresAt,
          sourceTransactionId: entry.sourceId,
          orderId: entry.orderId,
          couponCodeId: entry.couponCodeId,
          reason: entry.reason,
          createdByType: actor.type,
          createdById: actor.id,
          // Un milisegundo por movimiento: el orden del libro es el de inserción.
          createdAt: new Date(now.getTime() + index),
        };
      });
      await tx.valueTransaction.createMany({ data: rows });
      await tx.valueAccount.update({
        where: { id: account!.id },
        data: { balance: BigInt(balance), version: { increment: 1 } },
      });
      return ok({ value, balance });
    });
  }

  /**
   * Cupón personal en `promotions`: una promoción del sistema por valor y compra mínima
   * (`PUNTOS_<céntimos>_<mínimo>`, de pedido, por cupón, activa, `managed_by = loyalty`, sin
   * aprobación del ERP: es dinero del cliente) con un cupón `customer_bound` de un uso, y el
   * código del cliente con su vencimiento.
   */
  private async createCoupon(
    tx: Prisma.TransactionClient,
    customerId: string,
    coupon: NewCoupon,
    now: Date,
  ): Promise<Result<void, DomainError>> {
    const code = `PUNTOS_${coupon.valueCents}_${coupon.minimumSubtotalCents}`;
    const soles = (coupon.valueCents / 100).toFixed(2);
    const endsAt = new Date(now);
    endsAt.setUTCFullYear(endsAt.getUTCFullYear() + MANAGED_PROMOTION_YEARS);
    const promotionId = this.ids.next();
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO promotions (id, code, name, public_name, description, class, trigger, status,
                              condition_logic, priority, starts_at, ends_at, combines_with_product,
                              combines_with_order, minimum_subtotal_cents, exclude_discounted_items,
                              managed_by, updated_at)
      VALUES (${promotionId}::uuid, ${code}, ${`Canje de puntos S/ ${soles}`}, ${`Canje de puntos (S/ ${soles})`},
              'Cupón personal creado al canjear puntos', 'order', 'coupon', 'active', 'all', 0, ${now},
              ${endsAt}, true, true, ${BigInt(coupon.minimumSubtotalCents)}, false, 'loyalty', ${now})
      ON CONFLICT (code) DO NOTHING
      RETURNING id`;
    let couponId: string;
    if (inserted.length === 1) {
      await tx.promotionAction.create({
        data: {
          promotionId,
          type: 'amount_off_order',
          params: { amountCents: coupon.valueCents },
          position: 0,
        },
      });
      await tx.promotionCondition.create({
        data: {
          promotionId,
          type: 'min_subtotal',
          params: { amountCents: coupon.minimumSubtotalCents },
          position: 0,
        },
      });
      couponId = this.ids.next();
      await tx.coupon.create({
        data: {
          id: couponId,
          promotionId,
          kind: 'customer_bound',
          name: 'Canje de puntos',
          usageLimitPerCode: 1,
        },
      });
    } else {
      const existing = await tx.promotion.findUnique({
        where: { code },
        select: { managedBy: true, coupons: { select: { id: true }, take: 1 } },
      });
      if (existing?.managedBy !== 'loyalty' || existing.coupons.length === 0) {
        return err(
          DomainError.conflict(
            'loyalty.promotion_code_conflict',
            `Ya existe una promoción ${code} que no es del programa de puntos`,
          ),
        );
      }
      couponId = existing.coupons[0]!.id;
    }
    const created = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO coupon_codes (id, coupon_id, code, customer_id, expires_at)
      VALUES (${coupon.couponCodeId}::uuid, ${couponId}::uuid, ${coupon.code}, ${customerId}::uuid, ${coupon.expiresAt})
      ON CONFLICT (code) DO NOTHING
      RETURNING id`;
    if (created.length !== 1) {
      return err(DomainError.conflict('loyalty.coupon_code_taken', 'El código generado ya existe'));
    }
    return ok(undefined);
  }
}

/** `PTS` + 9 caracteres sin ambiguos (sin 0/O, 1/I/L): 32⁹ ≈ 3,5 × 10¹³ combinaciones. */
@Injectable()
export class CryptoPointsCodes implements PointsCodes {
  private static readonly ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  next(): string {
    const { ALPHABET } = CryptoPointsCodes;
    let code = 'PTS';
    for (let i = 0; i < 9; i++) code += ALPHABET[randomInt(ALPHABET.length)];
    return code;
  }
}

// ── Consultas ────────────────────────────────────────────────────────────────

/** Lo pagado en productos del pedido `o`, sin envío, menos lo devuelto y los contracargos perdidos. */
const BASE_SQL = `
  GREATEST(
    o.total_cents - (o.shipping_cents - o.shipping_discount_cents) - o.refunded_cents
    - COALESCE((SELECT sum(d.amount_cents) FROM disputes d JOIN payments p ON p.id = d.payment_id
                 WHERE p.order_id = o.id AND d.status = 'lost'), 0),
    0)`;

interface CandidateRow {
  order_id: string;
  customer_id: string;
  number: bigint;
  base: bigint;
}

const candidate = (r: CandidateRow): AccrualCandidate => ({
  customerId: r.customer_id,
  orderId: r.order_id,
  orderNumber: r.number.toString(),
  baseCents: Number(r.base),
});

@Injectable()
export class PrismaLoyaltyQueries implements LoyaltyQueries {
  constructor(private readonly prisma: PrismaService) {}

  async account(customerId: string): Promise<AccountState | null> {
    const row = await this.prisma.valueAccount.findFirst({
      where: { customerId, type: 'loyalty_points' },
      select: { id: true, balance: true, status: true },
    });
    return row === null ? null : loadState(this.prisma, row, false);
  }

  async customer(customerId: string): Promise<CustomerRef | null> {
    const row = await this.prisma.customer.findFirst({
      where: { id: customerId, status: { not: 'anonymized' } },
      select: { id: true, email: true, firstName: true, lastName: true },
    });
    return row === null
      ? null
      : { customerId: row.id, email: row.email, name: `${row.firstName} ${row.lastName}`.trim() };
  }

  async pendingOrders(customerId: string, since: Date): Promise<PendingOrder[]> {
    const rows = await this.prisma.$queryRawUnsafe<
      { order_id: string; number: bigint; base: bigint; paid_at: Date }[]
    >(
      `SELECT o.id AS order_id, o.number, ${BASE_SQL} AS base, o.paid_at
         FROM orders o
        WHERE o.customer_id = $1::uuid AND o.status = 'confirmed' AND o.paid_at >= $2
        ORDER BY o.paid_at DESC
        LIMIT 50`,
      customerId,
      since,
    );
    return rows.map((r) => ({
      orderId: r.order_id,
      orderNumber: r.number.toString(),
      baseCents: Number(r.base),
      paidAt: r.paid_at,
    }));
  }

  async transactions(
    customerId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: TransactionView[]; total: number }> {
    const where = { account: { customerId, type: 'loyalty_points' as const } };
    const [rows, total] = await Promise.all([
      this.prisma.valueTransaction.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { order: { select: { number: true } }, couponCode: { select: { code: true } } },
      }),
      this.prisma.valueTransaction.count({ where }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        type: r.type as EntryType,
        points: Number(r.amount),
        balanceAfter: Number(r.balanceAfter),
        reason: r.reason,
        orderId: r.orderId,
        orderNumber: r.order?.number.toString() ?? null,
        couponCode: r.couponCode?.code ?? null,
        expiresAt: r.expiresAt,
        createdByType: r.createdByType,
        createdById: r.createdById,
        createdAt: r.createdAt,
      })),
    };
  }

  async accounts(filter: AccountFilter): Promise<{ items: AccountSummary[]; total: number }> {
    const q = filter.q?.trim();
    const where: Prisma.ValueAccountWhereInput = {
      type: 'loyalty_points',
      customer:
        q === undefined || q === ''
          ? { isNot: null }
          : {
              OR: [
                { email: { contains: q, mode: 'insensitive' } },
                { firstName: { contains: q, mode: 'insensitive' } },
                { lastName: { contains: q, mode: 'insensitive' } },
              ],
            },
    };
    const [rows, total] = await Promise.all([
      this.prisma.valueAccount.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: { customer: { select: { id: true, email: true, firstName: true, lastName: true } } },
      }),
      this.prisma.valueAccount.count({ where }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        customerId: r.customer!.id,
        email: r.customer!.email,
        name: `${r.customer!.firstName} ${r.customer!.lastName}`.trim(),
        balance: Number(r.balance),
        status: r.status,
        updatedAt: r.updatedAt,
      })),
    };
  }

  async liability(
    from: Date | null,
    to: Date | null,
    now: Date,
    centsPerHundredPoints: number,
  ): Promise<Liability> {
    const sums = await this.prisma.$queryRaw<{ type: EntryType; points: bigint }[]>`
      SELECT t.type::text AS type, sum(t.amount) AS points
        FROM value_transactions t
        JOIN value_accounts a ON a.id = t.account_id AND a.type = 'loyalty_points'
       WHERE (${from}::timestamptz IS NULL OR t.created_at >= ${from}::timestamptz)
         AND (${to}::timestamptz IS NULL OR t.created_at <= ${to}::timestamptz)
       GROUP BY t.type`;
    const [accounts] = await this.prisma.$queryRaw<
      { outstanding: bigint | null; debt: bigint | null; n: bigint }[]
    >`
      SELECT sum(balance) FILTER (WHERE balance > 0 AND status = 'active') AS outstanding,
             -sum(balance) FILTER (WHERE balance < 0) AS debt,
             count(*) AS n
        FROM value_accounts
       WHERE type = 'loyalty_points'`;
    const [open] = await this.prisma.$queryRaw<{ points: bigint | null }[]>`
      SELECT -sum(t.amount) AS points
        FROM value_transactions t
        JOIN coupon_codes cc ON cc.id = t.coupon_code_id
       WHERE t.type = 'redeem' AND cc.is_active AND cc.used_count = 0 AND cc.reserved_count = 0
         AND cc.expires_at > ${now}
         AND NOT EXISTS (SELECT 1 FROM value_transactions f WHERE f.coupon_code_id = cc.id AND f.type = 'refund')`;
    const byType = Object.fromEntries(ENTRY_TYPES.map((type) => [type, 0])) as Record<EntryType, number>;
    for (const row of sums) if (row.type in byType) byType[row.type] = Number(row.points);
    const openCouponPoints = num(open?.points ?? null);
    return {
      byType,
      outstandingPoints: num(accounts?.outstanding ?? null),
      debtPoints: num(accounts?.debt ?? null),
      accounts: num(accounts?.n ?? 0n),
      openCouponPoints,
      openCouponCents: Math.floor((openCouponPoints * centsPerHundredPoints) / 100),
    };
  }

  async accrualCandidates(since: Date, limit: number): Promise<AccrualCandidate[]> {
    const rows = await this.prisma.$queryRawUnsafe<CandidateRow[]>(
      `SELECT o.id AS order_id, o.customer_id, o.number, b.base
         FROM orders o
         JOIN customers c ON c.id = o.customer_id AND c.status <> 'anonymized'
         JOIN loyalty_programs lp ON lp.code = '${PROGRAM_CODE}'
        CROSS JOIN LATERAL (SELECT ${BASE_SQL} AS base) b
        WHERE o.status = 'completed' AND o.paid_at >= $1
          AND floor(b.base * lp.points_per_sol / 100) >= 1
          AND NOT EXISTS (SELECT 1 FROM value_transactions t WHERE t.order_id = o.id AND t.type = 'earn')
          AND NOT EXISTS (SELECT 1 FROM value_accounts a
                           WHERE a.customer_id = o.customer_id AND a.type = 'loyalty_points'
                             AND a.status <> 'active')
        ORDER BY o.completed_at, o.id
        LIMIT $2`,
      since,
      limit,
    );
    return rows.map(candidate);
  }

  async revertCandidates(limit: number): Promise<AccrualCandidate[]> {
    const rows = await this.prisma.$queryRawUnsafe<CandidateRow[]>(
      `WITH money_back AS (
         SELECT r.order_id, COALESCE(r.processed_at, r.updated_at) AS at
           FROM refunds r
          WHERE r.status = 'succeeded'
            AND COALESCE(r.processed_at, r.updated_at) > now() - interval '${REVERT_WINDOW_DAYS} days'
         UNION ALL
         SELECT p.order_id, d.resolved_at
           FROM disputes d JOIN payments p ON p.id = d.payment_id
          WHERE d.status = 'lost' AND d.resolved_at > now() - interval '${REVERT_WINDOW_DAYS} days'
       ), latest AS (SELECT order_id, max(at) AS at FROM money_back GROUP BY order_id)
       SELECT o.id AS order_id, a.customer_id, o.number, b.base
         FROM latest m
         JOIN orders o ON o.id = m.order_id
         JOIN value_transactions t ON t.order_id = o.id AND t.type = 'earn'
         JOIN value_accounts a ON a.id = t.account_id AND a.status = 'active'
        CROSS JOIN LATERAL (SELECT ${BASE_SQL} AS base) b
        WHERE m.at > (SELECT max(x.created_at) FROM value_transactions x
                       WHERE x.account_id = a.id AND x.order_id = o.id AND x.type IN ('earn', 'revert'))
        ORDER BY m.at
        LIMIT $1`,
      limit,
    );
    return rows.map(candidate);
  }

  async accountsWithDueLots(now: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ customer_id: string }[]>`
      SELECT a.customer_id
        FROM value_transactions t
        JOIN value_accounts a ON a.id = t.account_id AND a.type = 'loyalty_points' AND a.status = 'active'
       WHERE t.amount > 0 AND t.expires_at IS NOT NULL AND t.expires_at <= ${now}
         AND t.amount + COALESCE((SELECT sum(c.amount) FROM value_transactions c
                                   WHERE c.source_transaction_id = t.id), 0) > 0
       GROUP BY a.customer_id
       ORDER BY min(t.expires_at)
       LIMIT ${limit}`;
    return rows.map((r) => r.customer_id);
  }

  async expiredCoupons(now: Date, limit: number): Promise<{ customerId: string; couponCodeId: string }[]> {
    const rows = await this.prisma.$queryRaw<{ customer_id: string; coupon_code_id: string }[]>`
      SELECT DISTINCT a.customer_id, cc.id AS coupon_code_id, cc.expires_at
        FROM value_transactions t
        JOIN value_accounts a ON a.id = t.account_id AND a.type = 'loyalty_points' AND a.status = 'active'
        JOIN coupon_codes cc ON cc.id = t.coupon_code_id
       WHERE t.type = 'redeem' AND cc.expires_at <= ${now} AND cc.used_count = 0 AND cc.reserved_count = 0
         AND NOT EXISTS (SELECT 1 FROM value_transactions f WHERE f.coupon_code_id = cc.id AND f.type = 'refund')
       ORDER BY cc.expires_at
       LIMIT ${limit}`;
    return rows.map((r) => ({ customerId: r.customer_id, couponCodeId: r.coupon_code_id }));
  }
}

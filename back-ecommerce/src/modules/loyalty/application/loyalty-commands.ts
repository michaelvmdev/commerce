import { Inject, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type AccountState,
  couponStatusOf,
  expiringSoon,
  NO_CHANGES,
  planAccrual,
  planAdjustment,
  planCouponRefund,
  planExpirations,
  planRedeem,
  type PointsCoupon,
  type PointsMutation,
  replay,
  spendable,
} from '../domain/ledger';
import {
  type LoyaltyProgram,
  type ProgramProps,
  type ProgramSettings,
  type RedemptionOption,
} from '../domain/program';
import {
  type AccountFilter,
  type AccountSummary,
  type Actor,
  type CouponView,
  type CustomerRef,
  type Liability,
  LOYALTY_PROGRAM_REPOSITORY,
  LOYALTY_QUERIES,
  type LoyaltyProgramRepository,
  type LoyaltyQueries,
  POINTS_CODES,
  POINTS_LEDGER,
  type PointsCodes,
  type PointsLedger,
  type TransactionView,
} from './ports';

/** Días hacia adelante en que se avisa lo que vence. */
export const EXPIRING_SOON_DAYS = 30;
/** Cupones que se muestran (los más recientes). */
const COUPONS_SHOWN = 20;
const MAINTENANCE_BATCH = 200;
const CODE_ATTEMPTS = 3;

const EMPTY: AccountState = { status: 'active', balance: 0, entries: [], coupons: [] };
const SYSTEM: Actor = { type: 'system', id: null };

const programMissing = () =>
  DomainError.notFound('loyalty.program_not_found', 'No hay un programa de puntos configurado');

function couponView(coupon: PointsCoupon, now: Date): CouponView {
  return {
    couponCodeId: coupon.couponCodeId,
    code: coupon.code,
    points: coupon.points,
    valueCents: coupon.valueCents,
    status: couponStatusOf(coupon, now),
    createdAt: coupon.createdAt,
    expiresAt: coupon.expiresAt,
  };
}

const recentCoupons = (coupons: readonly PointsCoupon[], now: Date): CouponView[] =>
  [...coupons]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, COUPONS_SHOWN)
    .map((c) => couponView(c, now));

export interface PointsBalance {
  readonly balance: number;
  readonly spendable: number;
  /** Puntos debidos por reversiones de lo ya gastado. */
  readonly debt: number;
  readonly expiringSoon: { points: number; expiresAt: Date }[];
}

function balanceOf(state: AccountState, now: Date): PointsBalance {
  const ledger = replay(state.entries);
  return {
    balance: state.balance,
    spendable: spendable(ledger, now),
    debt: ledger.debt,
    expiringSoon: expiringSoon(ledger, now, EXPIRING_SOON_DAYS),
  };
}

export interface PendingPoints {
  readonly points: number;
  readonly orders: { orderId: string; orderNumber: string; points: number; paidAt: Date }[];
}

async function pendingOf(
  queries: LoyaltyQueries,
  program: LoyaltyProgram,
  customerId: string,
): Promise<PendingPoints> {
  const { startedAt } = program.snapshot();
  if (!program.isActive || startedAt === null) return { points: 0, orders: [] };
  const orders = (await queries.pendingOrders(customerId, startedAt))
    .map((o) => ({
      orderId: o.orderId,
      orderNumber: o.orderNumber,
      points: program.pointsFor(o.baseCents),
      paidAt: o.paidAt,
    }))
    .filter((o) => o.points > 0);
  return { points: orders.reduce((sum, o) => sum + o.points, 0), orders };
}

// ── Cliente ──────────────────────────────────────────────────────────────────

export interface ProgramInfo {
  readonly active: boolean;
  readonly name: string;
  readonly pointsPerSol: string;
  readonly centsPerHundredPoints: number;
  readonly minRedeemPoints: number;
  readonly maxRedeemPercent: number;
  readonly expirationMonths: number | null;
  readonly couponValidDays: number;
  readonly options: (RedemptionOption & { readonly affordable: boolean })[];
}

export interface MyLoyalty extends PointsBalance {
  readonly program: ProgramInfo;
  readonly pending: PendingPoints;
  readonly coupons: CouponView[];
}

function programInfo(program: LoyaltyProgram, available: number): ProgramInfo {
  const p = program.snapshot();
  return {
    active: p.isActive,
    name: p.name,
    pointsPerSol: p.pointsPerSol,
    centsPerHundredPoints: p.centsPerHundredPoints,
    minRedeemPoints: p.minRedeemPoints,
    maxRedeemPercent: p.maxRedeemPercent,
    expirationMonths: p.expirationMonths,
    couponValidDays: p.couponValidDays,
    options: program
      .redemptionOptions()
      .map((option) => ({ ...option, affordable: p.isActive && option.points <= available })),
  };
}

export class GetMyLoyaltyQuery {
  constructor(readonly customerId: string) {}
}

/** Saldo, puntos por llegar, lo que vence pronto, opciones de canje y cupones del cliente. */
@QueryHandler(GetMyLoyaltyQuery)
export class GetMyLoyaltyHandler implements IQueryHandler<GetMyLoyaltyQuery, Result<MyLoyalty, DomainError>> {
  constructor(
    @Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository,
    @Inject(LOYALTY_QUERIES) private readonly queries: LoyaltyQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetMyLoyaltyQuery): Promise<Result<MyLoyalty, DomainError>> {
    const program = await this.programs.get();
    if (program === null) return err(programMissing());
    const now = this.clock.now();
    const state = (await this.queries.account(query.customerId)) ?? EMPTY;
    const balance = balanceOf(state, now);
    return ok({
      ...balance,
      program: programInfo(program, state.status === 'active' ? balance.spendable : 0),
      pending: await pendingOf(this.queries, program, query.customerId),
      coupons: recentCoupons(state.coupons, now),
    });
  }
}

export class ListPointsTransactionsQuery {
  constructor(
    readonly customerId: string,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListPointsTransactionsQuery)
export class ListPointsTransactionsHandler implements IQueryHandler<
  ListPointsTransactionsQuery,
  { items: TransactionView[]; total: number }
> {
  constructor(@Inject(LOYALTY_QUERIES) private readonly queries: LoyaltyQueries) {}

  execute(query: ListPointsTransactionsQuery): Promise<{ items: TransactionView[]; total: number }> {
    return this.queries.transactions(query.customerId, query.page, query.pageSize);
  }
}

export class RedeemPointsCommand {
  constructor(
    readonly customerId: string,
    readonly points: number,
  ) {}
}

export interface RedeemResult {
  readonly coupon: CouponView;
  readonly balance: number;
}

/** Canjea puntos por un cupón personal de monto fijo que el cliente aplica en el carrito. */
@CommandHandler(RedeemPointsCommand)
export class RedeemPointsHandler implements ICommandHandler<
  RedeemPointsCommand,
  Result<RedeemResult, DomainError>
> {
  constructor(
    @Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository,
    @Inject(POINTS_LEDGER) private readonly ledger: PointsLedger,
    @Inject(POINTS_CODES) private readonly codes: PointsCodes,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: RedeemPointsCommand): Promise<Result<RedeemResult, DomainError>> {
    const program = await this.programs.get();
    if (program === null) return err(programMissing());
    for (let attempt = 1; ; attempt++) {
      const now = this.clock.now();
      const code = this.codes.next();
      const result = await this.ledger.mutate(
        cmd.customerId,
        { type: 'customer', id: cmd.customerId },
        (state) => {
          const planned = planRedeem(state, program, { points: cmd.points, code, now }, () =>
            this.ids.next(),
          );
          if (!planned.ok) return planned;
          const coupon = planned.value.coupon!;
          return ok({
            mutation: planned.value,
            value: {
              couponCodeId: coupon.couponCodeId,
              code: coupon.code,
              points: coupon.points,
              valueCents: coupon.valueCents,
              status: 'available' as const,
              createdAt: now,
              expiresAt: coupon.expiresAt,
            },
          });
        },
      );
      if (!result.ok && result.error.code === 'loyalty.coupon_code_taken' && attempt < CODE_ATTEMPTS)
        continue;
      if (!result.ok) return result;
      return ok({ coupon: result.value.value, balance: result.value.balance });
    }
  }
}

export class CancelPointsCouponCommand {
  constructor(
    readonly customerId: string,
    readonly couponCodeId: string,
  ) {}
}

/** Anula un cupón de puntos sin usar y devuelve los puntos. */
@CommandHandler(CancelPointsCouponCommand)
export class CancelPointsCouponHandler implements ICommandHandler<
  CancelPointsCouponCommand,
  Result<{ balance: number }, DomainError>
> {
  constructor(
    @Inject(POINTS_LEDGER) private readonly ledger: PointsLedger,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: CancelPointsCouponCommand): Promise<Result<{ balance: number }, DomainError>> {
    const now = this.clock.now();
    const result = await this.ledger.mutate(
      cmd.customerId,
      { type: 'customer', id: cmd.customerId },
      (state) => {
        const planned = planCouponRefund(state, cmd.couponCodeId, 'cancelled', now, () => this.ids.next());
        return planned.ok ? ok({ mutation: planned.value, value: undefined }) : planned;
      },
    );
    return result.ok ? ok({ balance: result.value.balance }) : result;
  }
}

// ── Backoffice ───────────────────────────────────────────────────────────────

export interface ProgramDetail extends ProgramProps {
  readonly options: RedemptionOption[];
}

const programDetail = (program: LoyaltyProgram): ProgramDetail => ({
  ...program.snapshot(),
  options: program.redemptionOptions(),
});

export class GetLoyaltyProgramQuery {}

@QueryHandler(GetLoyaltyProgramQuery)
export class GetLoyaltyProgramHandler implements IQueryHandler<
  GetLoyaltyProgramQuery,
  Result<ProgramDetail, DomainError>
> {
  constructor(@Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository) {}

  async execute(): Promise<Result<ProgramDetail, DomainError>> {
    const program = await this.programs.get();
    return program === null ? err(programMissing()) : ok(programDetail(program));
  }
}

export class UpdateLoyaltyProgramCommand {
  constructor(
    readonly settings: ProgramSettings,
    readonly expectedVersion: number,
  ) {}
}

/**
 * Cambia el programa. No es retroactivo: los lotes ya ganados conservan su vencimiento y los
 * cupones ya creados, su valor; las reglas nuevas rigen para lo que se gane o canjee desde ahora.
 */
@CommandHandler(UpdateLoyaltyProgramCommand)
export class UpdateLoyaltyProgramHandler implements ICommandHandler<
  UpdateLoyaltyProgramCommand,
  Result<ProgramDetail, DomainError>
> {
  constructor(
    @Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: UpdateLoyaltyProgramCommand): Promise<Result<ProgramDetail, DomainError>> {
    const program = await this.programs.get();
    if (program === null) return err(programMissing());
    const mismatch = () =>
      err(
        DomainError.conflict('loyalty.version_mismatch', 'El programa cambió mientras lo editabas; recarga', {
          currentVersion: program.version,
        }),
      );
    if (program.version !== cmd.expectedVersion) return mismatch();
    const updated = program.update(cmd.settings, this.clock.now());
    if (!updated.ok) return updated;
    if (updated.value && !(await this.programs.save(program, cmd.expectedVersion))) return mismatch();
    const saved = await this.programs.get();
    return ok(programDetail(saved ?? program));
  }
}

export class ListPointsAccountsQuery {
  constructor(readonly filter: AccountFilter) {}
}

@QueryHandler(ListPointsAccountsQuery)
export class ListPointsAccountsHandler implements IQueryHandler<
  ListPointsAccountsQuery,
  { items: AccountSummary[]; total: number }
> {
  constructor(@Inject(LOYALTY_QUERIES) private readonly queries: LoyaltyQueries) {}

  execute(query: ListPointsAccountsQuery): Promise<{ items: AccountSummary[]; total: number }> {
    return this.queries.accounts(query.filter);
  }
}

export interface AccountDetail extends PointsBalance {
  readonly customer: CustomerRef;
  readonly status: AccountState['status'];
  readonly pending: PendingPoints;
  readonly coupons: CouponView[];
}

export class GetPointsAccountQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(GetPointsAccountQuery)
export class GetPointsAccountHandler implements IQueryHandler<
  GetPointsAccountQuery,
  Result<AccountDetail, DomainError>
> {
  constructor(
    @Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository,
    @Inject(LOYALTY_QUERIES) private readonly queries: LoyaltyQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetPointsAccountQuery): Promise<Result<AccountDetail, DomainError>> {
    const customer = await this.queries.customer(query.customerId);
    if (customer === null) {
      return err(DomainError.notFound('loyalty.customer_not_found', 'El cliente no existe'));
    }
    const program = await this.programs.get();
    if (program === null) return err(programMissing());
    const now = this.clock.now();
    const state = (await this.queries.account(query.customerId)) ?? EMPTY;
    return ok({
      ...balanceOf(state, now),
      customer,
      status: state.status,
      pending: await pendingOf(this.queries, program, query.customerId),
      coupons: recentCoupons(state.coupons, now),
    });
  }
}

export class AdjustPointsCommand {
  constructor(
    readonly customerId: string,
    readonly points: number,
    readonly reason: string,
    readonly staffId: string,
  ) {}
}

/** Ajuste manual (compensación, corrección) con motivo y autor; queda en el libro como `adjust`. */
@CommandHandler(AdjustPointsCommand)
export class AdjustPointsHandler implements ICommandHandler<
  AdjustPointsCommand,
  Result<{ balance: number }, DomainError>
> {
  constructor(
    @Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository,
    @Inject(POINTS_LEDGER) private readonly ledger: PointsLedger,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: AdjustPointsCommand): Promise<Result<{ balance: number }, DomainError>> {
    const program = await this.programs.get();
    if (program === null) return err(programMissing());
    const now = this.clock.now();
    const result = await this.ledger.mutate(cmd.customerId, { type: 'staff', id: cmd.staffId }, (state) => {
      const planned = planAdjustment(state, program, { points: cmd.points, reason: cmd.reason, now }, () =>
        this.ids.next(),
      );
      return planned.ok ? ok({ mutation: planned.value, value: undefined }) : planned;
    });
    return result.ok ? ok({ balance: result.value.balance }) : result;
  }
}

export class GetPointsLiabilityQuery {
  constructor(
    readonly from: Date | null,
    readonly to: Date | null,
  ) {}
}

export interface LiabilityReport extends Liability {
  /** Valor del saldo vigente al canje de hoy (céntimos). */
  readonly outstandingCents: number;
  readonly centsPerHundredPoints: number;
}

/** Los puntos son un pasivo (doc 08 §4.2): emitidos, canjeados, vencidos y vigentes. */
@QueryHandler(GetPointsLiabilityQuery)
export class GetPointsLiabilityHandler implements IQueryHandler<
  GetPointsLiabilityQuery,
  Result<LiabilityReport, DomainError>
> {
  constructor(
    @Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository,
    @Inject(LOYALTY_QUERIES) private readonly queries: LoyaltyQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetPointsLiabilityQuery): Promise<Result<LiabilityReport, DomainError>> {
    if (query.from !== null && query.to !== null && query.from > query.to) {
      return err(
        DomainError.validation('loyalty.invalid_period', 'La fecha inicial es posterior a la final', {
          field: 'from',
        }),
      );
    }
    const program = await this.programs.get();
    if (program === null) return err(programMissing());
    const cents = program.snapshot().centsPerHundredPoints;
    const liability = await this.queries.liability(query.from, query.to, this.clock.now(), cents);
    return ok({
      ...liability,
      outstandingCents: Math.floor((liability.outstandingPoints * cents) / 100),
      centsPerHundredPoints: cents,
    });
  }
}

// ── Mantenimiento (Vercel Cron) ──────────────────────────────────────────────

export interface MaintenanceResult {
  readonly expiredAccounts: number;
  readonly refundedCoupons: number;
  readonly earned: number;
  readonly reverted: number;
  readonly failed: number;
}

export class RunLoyaltyMaintenanceCommand {}

/**
 * Corrida diaria: vence los lotes, devuelve los puntos de cupones vencidos sin usar y, si el
 * programa está activo, da los puntos de los pedidos cerrados (pasó el plazo de devolución) y
 * revierte los de pedidos con dinero devuelto después. Cada cuenta va en su transacción: una
 * falla no frena las demás (la siguiente corrida la reintenta).
 */
@CommandHandler(RunLoyaltyMaintenanceCommand)
export class RunLoyaltyMaintenanceHandler implements ICommandHandler<
  RunLoyaltyMaintenanceCommand,
  MaintenanceResult
> {
  private readonly logger = new Logger(RunLoyaltyMaintenanceHandler.name);

  constructor(
    @Inject(LOYALTY_PROGRAM_REPOSITORY) private readonly programs: LoyaltyProgramRepository,
    @Inject(LOYALTY_QUERIES) private readonly queries: LoyaltyQueries,
    @Inject(POINTS_LEDGER) private readonly ledger: PointsLedger,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(): Promise<MaintenanceResult> {
    const now = this.clock.now();
    const ids = () => this.ids.next();
    let failed = 0;
    const apply = async (
      customerId: string,
      plan: (state: AccountState) => PointsMutation | Result<PointsMutation, DomainError>,
    ): Promise<boolean> => {
      try {
        const result = await this.ledger.mutate(customerId, SYSTEM, (state) => {
          const planned = plan(state);
          const mutation = 'ok' in planned ? planned : ok(planned);
          return mutation.ok
            ? ok({ mutation: mutation.value, value: mutation.value.entries.length > 0 })
            : mutation;
        });
        if (result.ok) return result.value.value;
        this.logger.warn(`Puntos de ${customerId}: ${result.error.code} ${result.error.message}`);
      } catch (error) {
        this.logger.error(`Puntos de ${customerId}: ${(error as Error).message}`);
      }
      failed++;
      return false;
    };

    let expiredAccounts = 0;
    for (const customerId of await this.queries.accountsWithDueLots(now, MAINTENANCE_BATCH)) {
      if (
        await apply(customerId, (state) => ({ ...NO_CHANGES, entries: planExpirations(state, now, ids) }))
      ) {
        expiredAccounts++;
      }
    }
    let refundedCoupons = 0;
    for (const { customerId, couponCodeId } of await this.queries.expiredCoupons(now, MAINTENANCE_BATCH)) {
      if (await apply(customerId, (state) => planCouponRefund(state, couponCodeId, 'expired', now, ids))) {
        refundedCoupons++;
      }
    }
    let earned = 0;
    let reverted = 0;
    const program = await this.programs.get();
    const startedAt = program?.snapshot().startedAt ?? null;
    if (program !== null && program.isActive && startedAt !== null) {
      const accrue = (candidate: {
        customerId: string;
        orderId: string;
        orderNumber: string;
        baseCents: number;
      }) =>
        apply(candidate.customerId, (state) =>
          planAccrual(
            state,
            program,
            {
              orderId: candidate.orderId,
              orderNumber: candidate.orderNumber,
              baseCents: candidate.baseCents,
              now,
            },
            ids,
          ),
        );
      for (const candidate of await this.queries.accrualCandidates(startedAt, MAINTENANCE_BATCH)) {
        if (await accrue(candidate)) earned++;
      }
      for (const candidate of await this.queries.revertCandidates(MAINTENANCE_BATCH)) {
        if (await accrue(candidate)) reverted++;
      }
    }
    return { expiredAccounts, refundedCoupons, earned, reverted, failed };
  }
}

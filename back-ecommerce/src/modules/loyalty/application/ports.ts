import { type DomainError, type Result } from '@commerce/kernel';

import { type AccountState, type CouponStatus, type EntryType, type PointsMutation } from '../domain/ledger';
import { type LoyaltyProgram } from '../domain/program';

export interface LoyaltyProgramRepository {
  get(): Promise<LoyaltyProgram | null>;
  /** false si otra edición ganó (versión distinta). */
  save(program: LoyaltyProgram, expectedVersion: number): Promise<boolean>;
}

export interface Actor {
  readonly type: 'customer' | 'staff' | 'system';
  readonly id: string | null;
}

/**
 * Escritura en la cuenta de puntos de un cliente, en **una transacción**: crea la cuenta si falta,
 * la bloquea (`FOR UPDATE`), carga movimientos y cupones de puntos, llama a `plan` y escribe lo
 * que devuelve (movimientos con su saldo, cupón personal en `promotions`, desactivación) y el
 * saldo nuevo. Cliente inexistente o anonimizado → 404 `loyalty.customer_not_found`; código de
 * cupón repetido → 409 `loyalty.coupon_code_taken` (se reintenta con otro).
 */
export interface PointsLedger {
  mutate<T>(
    customerId: string,
    actor: Actor,
    plan: (state: AccountState) => Result<{ mutation: PointsMutation; value: T }, DomainError>,
  ): Promise<Result<{ value: T; balance: number }, DomainError>>;
}

export interface PointsCodes {
  /** Código de cupón nuevo, aleatorio y no adivinable (`PTS` + 9). */
  next(): string;
}

// ── Lecturas ─────────────────────────────────────────────────────────────────

export interface PendingOrder {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly baseCents: number;
  readonly paidAt: Date;
}

export interface TransactionView {
  readonly id: string;
  readonly type: EntryType;
  readonly points: number;
  readonly balanceAfter: number;
  readonly reason: string | null;
  readonly orderId: string | null;
  readonly orderNumber: string | null;
  readonly couponCode: string | null;
  readonly expiresAt: Date | null;
  readonly createdByType: 'customer' | 'staff' | 'system';
  readonly createdById: string | null;
  readonly createdAt: Date;
}

export interface AccountSummary {
  readonly customerId: string;
  readonly email: string;
  readonly name: string;
  readonly balance: number;
  readonly status: AccountState['status'];
  readonly updatedAt: Date;
}

export interface AccountFilter {
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface CustomerRef {
  readonly customerId: string;
  readonly email: string;
  readonly name: string;
}

export interface Liability {
  /** Puntos por tipo de movimiento en el periodo (todo el historial si no hay fechas). */
  readonly byType: Readonly<Record<EntryType, number>>;
  /** Saldo vigente de las cuentas activas (positivo) y deuda (cuentas en negativo). */
  readonly outstandingPoints: number;
  readonly debtPoints: number;
  readonly accounts: number;
  /** Puntos en cupones vigentes sin usar (ya descontados del saldo). */
  readonly openCouponPoints: number;
  readonly openCouponCents: number;
}

export interface AccrualCandidate {
  readonly customerId: string;
  readonly orderId: string;
  readonly orderNumber: string;
  readonly baseCents: number;
}

export interface LoyaltyQueries {
  /** Cuenta del cliente (null si nunca tuvo movimientos). */
  account(customerId: string): Promise<AccountState | null>;
  customer(customerId: string): Promise<CustomerRef | null>;
  /** Pedidos pagados, sin cerrar ni cancelar, desde `since`: puntos por llegar. */
  pendingOrders(customerId: string, since: Date): Promise<PendingOrder[]>;
  transactions(
    customerId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: TransactionView[]; total: number }>;
  accounts(filter: AccountFilter): Promise<{ items: AccountSummary[]; total: number }>;
  liability(from: Date | null, to: Date | null, now: Date, centsPerHundredPoints: number): Promise<Liability>;
  /** Pedidos cerrados (`completed`) pagados desde `since` que aún no ganaron puntos. */
  accrualCandidates(since: Date, limit: number): Promise<AccrualCandidate[]>;
  /** Pedidos con puntos y dinero devuelto (o contracargo perdido) después de su último movimiento. */
  revertCandidates(limit: number): Promise<AccrualCandidate[]>;
  /** Clientes con lotes vencidos sin procesar. */
  accountsWithDueLots(now: Date, limit: number): Promise<string[]>;
  /** Cupones de puntos vencidos sin usar ni devolver. */
  expiredCoupons(now: Date, limit: number): Promise<{ customerId: string; couponCodeId: string }[]>;
}

export interface CouponView {
  readonly couponCodeId: string;
  readonly code: string;
  readonly points: number;
  readonly valueCents: number;
  readonly status: CouponStatus;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export const LOYALTY_PROGRAM_REPOSITORY = Symbol('LoyaltyProgramRepository');
export const POINTS_LEDGER = Symbol('PointsLedger');
export const POINTS_CODES = Symbol('PointsCodes');
export const LOYALTY_QUERIES = Symbol('LoyaltyQueries');

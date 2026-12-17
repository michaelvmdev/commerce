import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import {
  type ClosingFacts,
  type DailySalesClosing,
  type DailySalesClosingProps,
} from '../domain/daily-closing';
import {
  type PspProvider,
  type PspReceivable,
  type ReceivableCredit,
  type ReceivableStatus,
} from '../domain/psp-receivable';
import { type PspSettlement, type PspSettlementProps, type SettlementStatus } from '../domain/psp-settlement';

export const PSP_RECEIVABLE_REPOSITORY = Symbol('PSP_RECEIVABLE_REPOSITORY');
export const SETTLEMENT_REPOSITORY = Symbol('SETTLEMENT_REPOSITORY');
export const SETTLEMENT_MATCHING = Symbol('SETTLEMENT_MATCHING');
export const DAILY_CLOSING_REPOSITORY = Symbol('DAILY_CLOSING_REPOSITORY');
export const CLOSING_FACTS = Symbol('CLOSING_FACTS');
export const RECEIVABLES_POLICY = Symbol('RECEIVABLES_POLICY');
export const RECEIVABLES_READ_MODEL = Symbol('RECEIVABLES_READ_MODEL');

/** Cuentas por cobrar a la pasarela (una por cargo). */
export interface PspReceivableRepository {
  findByCharge(provider: PspProvider, chargeId: string): Promise<PspReceivable | null>;
  /** La del pedido de la tienda (por su pedido de venta); null si aún no llega. */
  findForEcommerceOrder(externalOrderId: string): Promise<PspReceivable | null>;
  /** Pedido de venta que nació del pedido de la tienda; null si aún no existe. */
  salesOrderIdFor(externalOrderId: string): Promise<string | null>;
  /** false si otra entrega del mismo evento la creó antes (índice único del cargo). */
  create(receivable: PspReceivable): Promise<boolean>;
  /**
   * Guarda un reembolso con concurrencia optimista (conflicto si la cuenta cambió). `false` si el
   * mismo reembolso ya estaba (índice único).
   */
  addCredit(
    receivable: PspReceivable,
    credit: ReceivableCredit,
    expectedVersion: number,
  ): Promise<Result<boolean, DomainError>>;
}

export interface SettlementRepository {
  findById(id: string): Promise<PspSettlement | null>;
  /** Solo el estado y el depósito (las filas se cruzan con `SettlementMatching`); `false` si cambió. */
  saveDeposit(settlement: PspSettlement, expectedVersion: number): Promise<boolean>;
}

/**
 * Cruce en **una transacción**: bloquea la liquidación y las cuentas por cobrar de sus cargos
 * pendientes (`FOR UPDATE`), aplica `PspSettlement.match` y guarda filas, cuentas y contracargos.
 */
export interface SettlementMatching {
  /** Guarda la liquidación nueva y la cruza. Conflicto si ya existía esa liquidación. */
  register(settlement: PspSettlement, nextId: () => string): Promise<Result<PspSettlement, DomainError>>;
  /** Vuelve a cruzar las filas pendientes (llegó el cobro o el reembolso que faltaba). */
  rematch(
    settlementId: string,
    expectedVersion: number,
    nextId: () => string,
  ): Promise<Result<PspSettlement, DomainError>>;
}

export interface DailyClosingRepository {
  find(date: IsoDate): Promise<DailySalesClosing | null>;
  /** Inserta o reemplaza; nunca pisa un día ya cerrado (`false`). */
  save(closing: DailySalesClosing): Promise<boolean>;
}

export interface ClosingPolicy {
  /** Días que la pasarela tarda como máximo en liquidar un cargo. */
  readonly settlementDays: number;
  /** Días entre la liquidación y el depósito en el banco. */
  readonly depositDays: number;
}

/** Plazos vigentes (`business_policies` `psp_settlement_days` y `psp_deposit_days`). */
export interface ReceivablesPolicy {
  closingPolicy(on: IsoDate): Promise<ClosingPolicy>;
}

/** Lee los hechos del cierre de una fecha de Lima. */
export interface ClosingFactsSource {
  factsFor(date: IsoDate, policy: ClosingPolicy): Promise<ClosingFacts>;
}

// ─── Lecturas ───────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface ReceivableFilter {
  readonly status: ReceivableStatus | null;
  /** Cargo o número de pedido (`WEB-1001`). */
  readonly q: string | null;
  /** Solo los que la pasarela aún debe (saldo distinto de cero). */
  readonly outstanding: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export interface ReceivableRow {
  readonly id: string;
  readonly provider: string;
  readonly chargeId: string;
  readonly salesOrderId: string | null;
  readonly salesOrderNumber: string | null;
  readonly customerName: string | null;
  readonly currency: string;
  readonly totalCents: number;
  readonly creditedCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  readonly estimatedFeeCents: number | null;
  readonly status: ReceivableStatus;
  readonly chargedAt: Date;
}

export interface ReceivableDetail extends ReceivableRow {
  readonly credits: readonly ReceivableCredit[];
  readonly settlements: readonly {
    readonly settlementId: string;
    readonly externalId: string;
    readonly settlementDate: IsoDate;
    readonly kind: string;
    readonly amountCents: number;
    readonly feeCents: number;
    readonly feeTaxCents: number;
  }[];
  readonly version: number;
}

export interface SettlementFilter {
  readonly status: SettlementStatus | null;
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface SettlementRow {
  readonly id: string;
  readonly provider: string;
  readonly externalId: string;
  readonly settlementDate: IsoDate;
  readonly currency: string;
  readonly grossCents: number;
  readonly feesCents: number;
  readonly feesTaxCents: number;
  readonly refundsCents: number;
  readonly chargebacksCents: number;
  readonly netCents: number;
  readonly status: SettlementStatus;
  readonly items: number;
  readonly unmatchedItems: number;
  readonly depositedAt: Date | null;
}

export interface ClosingFilter {
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface ReceivablesReadModel {
  listReceivables(filter: ReceivableFilter): Promise<Page<ReceivableRow>>;
  receivable(id: string): Promise<ReceivableDetail | null>;
  listSettlements(filter: SettlementFilter): Promise<Page<SettlementRow>>;
  settlement(id: string): Promise<PspSettlementProps | null>;
  listClosings(filter: ClosingFilter): Promise<Page<DailySalesClosingProps>>;
}

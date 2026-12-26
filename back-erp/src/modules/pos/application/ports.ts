import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type PosRegister } from '../domain/pos-register';
import {
  type PlannedRefund,
  type PlannedReturnLine,
  type ReturnKind,
  type SoldLine,
} from '../domain/pos-return';
import {
  type CatalogItem,
  type InvoiceKind,
  type PaymentMedium,
  type PricedLine,
  type SaleBuyer,
  type SalePayment,
  type SaleTotals,
} from '../domain/pos-sale';
import { type CashFlows, type CashMovementKind, type PosSession } from '../domain/pos-session';

export const POS_REGISTER_REPOSITORY = Symbol('POS_REGISTER_REPOSITORY');
export const POS_SESSION_REPOSITORY = Symbol('POS_SESSION_REPOSITORY');
export const POS_REFERENCE_DATA = Symbol('POS_REFERENCE_DATA');
export const POS_POLICY = Symbol('POS_POLICY');
export const POS_SALES = Symbol('POS_SALES');
export const POS_RETURNS = Symbol('POS_RETURNS');
export const POS_READ_MODEL = Symbol('POS_READ_MODEL');

export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

export interface PosRegisterRepository {
  findById(id: string): Promise<PosRegister | null>;
  /** 409 `pos.register_code_taken` si el código ya existe. */
  create(register: PosRegister): Promise<Result<void, DomainError>>;
  /** 409 `pos.version_mismatch` si otro la cambió. */
  save(register: PosRegister, expectedVersion: number): Promise<Result<void, DomainError>>;
}

export interface PosReferenceData {
  /** Almacén con su estado y si tiene ubicación por defecto. */
  warehouse(id: string): Promise<{ isActive: boolean; hasDefaultLocation: boolean } | null>;
  priceList(id: string): Promise<{ isActive: boolean; pricesIncludeTax: boolean } | null>;
  /** Precio de 1 unidad con IGV (lista de la caja o la `DEFAULT`) de cada variante pedida. */
  catalog(
    priceListId: string | null,
    variantIds: readonly string[],
    at: Date,
  ): Promise<Map<string, CatalogItem>>;
}

/** Parámetros y políticas vigentes (`settings`). */
export interface PosPolicy {
  igvRateBasisPoints(on: IsoDate): Promise<number | null>;
  /** `pos_max_discount_percent` en centésimas de punto (por defecto 10 %). */
  maxDiscountBasisPoints(on: IsoDate): Promise<number>;
  /** `pos_cash_difference_tolerance_cents` (por defecto 0). */
  cashToleranceCents(on: IsoDate): Promise<number>;
  /** `boleta_identification_threshold_pen` en céntimos; null si no hay. */
  identificationThresholdCents(on: IsoDate): Promise<number | null>;
  /** `return_window_days` (por defecto 30). */
  returnWindowDays(on: IsoDate): Promise<number>;
}

export interface CashMovementRecord {
  readonly id: string;
  readonly kind: CashMovementKind;
  readonly amountCents: number;
  readonly reason: string;
  readonly createdBy: StaffRef;
  readonly at: Date;
}

export interface PosSessionRepository {
  findById(id: string): Promise<PosSession | null>;
  /**
   * Abre el turno con el efectivo que dejó el anterior (leído con bloqueo de la caja). 409
   * `pos.session_already_open` si la caja o el cajero ya tienen uno abierto.
   */
  open(
    build: (input: { number: string; previousCashCents: number }) => Result<PosSession, DomainError>,
    registerId: string,
    cashierUserId: string,
  ): Promise<Result<PosSession, DomainError>>;
  flows(sessionId: string): Promise<CashFlows>;
  /** Con el turno bloqueado; 409 `pos.session_closed` si ya cerró. */
  addMovement(sessionId: string, movement: CashMovementRecord): Promise<Result<void, DomainError>>;
  /** Cierra el turno y deja en la caja lo contado menos el depósito. */
  close(session: PosSession, expectedVersion: number): Promise<Result<void, DomainError>>;
}

export interface RecordSaleInput {
  readonly saleId: string;
  readonly sessionId: string;
  readonly warehouseId: string;
  readonly staff: StaffRef;
  readonly invoiceKind: InvoiceKind;
  readonly buyer: SaleBuyer;
  readonly lines: readonly PricedLine[];
  readonly totals: SaleTotals;
  readonly payments: readonly SalePayment[];
  readonly changeCents: number;
  readonly now: Date;
}

/** Lo que falta de una venta: comprobante y cuenta por cobrar de cada pago con tarjeta o billetera. */
export interface PendingSale {
  readonly id: string;
  readonly number: string;
  readonly salesOrderId: string;
  readonly sessionId: string;
  readonly status: 'pending' | 'completed';
  readonly totalCents: number;
  readonly changeCents: number;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: Date;
  readonly payments: readonly {
    readonly provider: string;
    readonly operationNumber: string;
    readonly amountCents: number;
  }[];
}

/** Lo vendido, para devolver: líneas, pagos y lo ya devuelto. */
export interface ReturnableSale {
  readonly id: string;
  readonly number: string;
  readonly sessionId: string;
  readonly registerId: string;
  readonly warehouseId: string;
  readonly salesOrderId: string;
  readonly status: 'pending' | 'completed';
  readonly createdAt: Date;
  readonly lines: readonly SoldLine[];
  readonly payments: readonly {
    readonly id: string;
    readonly medium: PaymentMedium;
    readonly provider: string | null;
    readonly operationNumber: string | null;
    readonly amountCents: number;
    readonly refundedCents: number;
  }[];
}

export interface PosSales {
  findPending(id: string): Promise<PendingSale | null>;
  findReturnable(id: string): Promise<ReturnableSale | null>;
  /**
   * En una transacción: pedido de venta `POS-` entregado, salida por venta del almacén de la caja y
   * la venta con sus pagos. 422 `inventory.insufficient_stock` si falta stock; repetida = la misma.
   */
  record(input: RecordSaleInput): Promise<Result<{ number: string; created: boolean }, DomainError>>;
  markCompleted(id: string, at: Date): Promise<void>;
  markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void>;
  /** Ventas pendientes cuyo reintento ya toca. */
  due(at: Date, limit: number): Promise<string[]>;
}

export interface RecordReturnInput {
  readonly returnId: string;
  readonly kind: ReturnKind;
  readonly sale: ReturnableSale;
  readonly sessionId: string;
  readonly reason: string;
  readonly lines: readonly PlannedReturnLine[];
  readonly amountCents: number;
  readonly refunds: readonly PlannedRefund[];
  readonly staff: StaffRef;
  readonly now: Date;
}

export interface PendingReturn {
  readonly id: string;
  readonly number: string;
  readonly kind: ReturnKind;
  readonly reason: string;
  readonly saleNumber: string;
  readonly salesOrderId: string;
  readonly status: 'pending' | 'completed';
  readonly attempts: number;
  readonly createdAt: Date;
  readonly lines: readonly {
    readonly salesOrderLineId: string;
    readonly quantity: number;
    readonly amountCents: number;
    readonly taxCents: number;
  }[];
  readonly refunds: readonly {
    readonly lineNumber: number;
    readonly provider: string;
    readonly operationNumber: string;
    readonly amountCents: number;
  }[];
}

export interface PosReturns {
  findPending(id: string): Promise<PendingReturn | null>;
  /**
   * En una transacción: reingreso `customer_return` al costo de salida, lo devuelto de las líneas y
   * la devolución con sus reembolsos. 409 `pos.sale_changed` si otra devolución se adelantó.
   */
  record(input: RecordReturnInput): Promise<Result<{ number: string }, DomainError>>;
  markCompleted(id: string, at: Date): Promise<void>;
  markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void>;
  due(at: Date, limit: number): Promise<string[]>;
}

// ─── Lecturas ───────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface RegisterView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly warehouse: { readonly id: string; readonly code: string; readonly name: string };
  readonly priceListId: string | null;
  readonly isActive: boolean;
  readonly cashOnHandCents: number;
  readonly openSession: { readonly id: string; readonly number: string; readonly cashierName: string } | null;
  readonly version: number;
}

export interface CatalogEntryView {
  readonly variantId: string;
  readonly sku: string;
  readonly barcode: string | null;
  readonly name: string;
  readonly unitPriceCents: number | null;
  readonly taxCategory: string;
  /** Disponible en el almacén de la caja. */
  readonly availableUnits: number;
}

export interface SessionSummaryView {
  readonly id: string;
  readonly number: string;
  readonly registerId: string;
  readonly registerCode: string;
  readonly cashierName: string;
  readonly status: string;
  readonly openedAt: string;
  readonly closedAt: string | null;
  readonly differenceCents: number | null;
}

/** Resumen del turno (informe Z). */
export interface SessionView extends SessionSummaryView {
  readonly cashierUserId: string;
  readonly previousCashCents: number;
  readonly openingFloatCents: number;
  readonly sales: { readonly count: number; readonly totalCents: number; readonly pendingCount: number };
  readonly returns: { readonly count: number; readonly totalCents: number };
  readonly byMedium: readonly {
    readonly medium: string;
    readonly provider: string | null;
    readonly collectedCents: number;
    readonly refundedCents: number;
  }[];
  readonly changeCents: number;
  readonly movements: readonly {
    readonly id: string;
    readonly kind: string;
    readonly amountCents: number;
    readonly reason: string;
    readonly createdAt: string;
  }[];
  readonly invoices: readonly {
    readonly docType: string;
    readonly count: number;
    readonly totalCents: number;
  }[];
  /** Solo al cerrar (arqueo ciego: mientras está abierto no se muestra lo esperado). */
  readonly closing: {
    readonly expectedCashCents: number;
    readonly countedCashCents: number;
    readonly differenceCents: number;
    readonly depositCents: number;
    readonly notes: string | null;
    readonly closedByName: string;
  } | null;
  readonly version: number;
}

export interface SaleSummaryView {
  readonly id: string;
  readonly number: string;
  readonly sessionNumber: string;
  readonly status: string;
  readonly totalCents: number;
  readonly customerName: string;
  readonly createdAt: string;
}

export interface SaleView extends SaleSummaryView {
  readonly salesOrderId: string;
  readonly invoiceKind: string;
  readonly customer: {
    readonly documentType: string;
    readonly documentNumber: string;
    readonly name: string;
  };
  readonly changeCents: number;
  readonly lastError: string | null;
  readonly lines: readonly {
    readonly salesOrderLineId: string;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly quantityReturned: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCents: number;
  }[];
  readonly payments: readonly {
    readonly id: string;
    readonly medium: string;
    readonly provider: string | null;
    readonly amountCents: number;
    readonly tenderedCents: number | null;
    readonly operationNumber: string | null;
    readonly cardBrand: string | null;
    readonly cardLast4: string | null;
  }[];
  readonly invoices: readonly {
    readonly id: string;
    readonly docType: string;
    readonly number: string;
    readonly status: string;
    readonly totalCents: number;
  }[];
  readonly returns: readonly {
    readonly id: string;
    readonly number: string;
    readonly kind: string;
    readonly amountCents: number;
  }[];
}

export interface ReturnView {
  readonly id: string;
  readonly number: string;
  readonly kind: string;
  readonly status: string;
  readonly saleId: string;
  readonly saleNumber: string;
  readonly sessionNumber: string;
  readonly reason: string;
  readonly amountCents: number;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly lines: readonly {
    readonly salesOrderLineId: string;
    readonly sku: string;
    readonly quantity: number;
    readonly amountCents: number;
    readonly toStatus: string;
  }[];
  readonly refunds: readonly {
    readonly medium: string;
    readonly provider: string | null;
    readonly amountCents: number;
  }[];
}

export interface PosReadModel {
  registers(): Promise<RegisterView[]>;
  register(id: string): Promise<RegisterView | null>;
  catalog(registerId: string, q: string, limit: number, at: Date): Promise<CatalogEntryView[] | null>;
  sessions(filter: {
    registerId: string | null;
    status: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<SessionSummaryView>>;
  session(id: string): Promise<SessionView | null>;
  sales(filter: {
    sessionId: string | null;
    status: string | null;
    q: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<SaleSummaryView>>;
  sale(id: string): Promise<SaleView | null>;
  returns(filter: {
    saleId: string | null;
    sessionId: string | null;
    status: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<ReturnView>>;
  return(id: string): Promise<ReturnView | null>;
}

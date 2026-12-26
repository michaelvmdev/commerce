import { type IsoDate } from '@commerce/peru';

import { type MatchTolerance, type OrderLineForMatch } from '../domain/matching';
import {
  type DetractionRule,
  type DetractionStatus,
  type InvoiceMatchStatus,
  type InvoiceStatus,
  type PayableStatus,
  type SupplierInvoice,
  type SupplierInvoiceProps,
} from '../domain/supplier-invoice';

export const SUPPLIER_INVOICE_REPOSITORY = Symbol('SUPPLIER_INVOICE_REPOSITORY');
export const PAYABLES_DIRECTORY = Symbol('PAYABLES_DIRECTORY');
export const PAYABLES_QUERIES = Symbol('PAYABLES_QUERIES');

/** Lo facturado de una línea de la OC cuando se hizo el match (para detectar cambios). */
export interface OrderLineSnapshot {
  readonly orderLineId: string;
  readonly quantityInvoiced: number;
  /** Diezmilésimas que suma esta factura. */
  readonly addTenThousandths: number;
}

export type CreateOutcome = 'created' | 'duplicate' | 'order_changed';

export interface SupplierInvoiceRepository {
  findById(id: string): Promise<SupplierInvoice | null>;
  findByDetraction(detractionId: string): Promise<SupplierInvoice | null>;
  exists(supplierId: string, sunatDocCode: string, series: string, number: string): Promise<boolean>;
  /**
   * En una transacción: bloquea las líneas de la OC y comprueba que lo facturado siga como en el
   * match (`order_changed` si no), guarda la factura con líneas, match, cuenta por pagar, cuotas,
   * detracción y archivo XML, y suma lo facturado a la OC. `duplicate` por el índice único.
   */
  create(
    invoice: SupplierInvoice,
    fileId: string | null,
    order: readonly OrderLineSnapshot[],
  ): Promise<CreateOutcome>;
  /** false si otro guardó antes (versión distinta). Al anular, devuelve lo facturado a la OC. */
  save(invoice: SupplierInvoice, expectedVersion: number): Promise<boolean>;
}

export interface SupplierRef {
  readonly id: string;
  readonly legalName: string;
  readonly status: 'prospect' | 'active' | 'blocked' | 'inactive';
  /** País del proveedor (`PE` = domiciliado). */
  readonly country: string;
}

export interface OrderForMatch {
  readonly id: string;
  readonly number: string;
  readonly supplierId: string;
  readonly currency: 'PEN' | 'USD';
  readonly status: string;
  readonly lines: readonly OrderLineForMatch[];
}

/** Datos de otros módulos que necesita el registro de una factura. */
export interface PayablesDirectory {
  /** RUC de la empresa (`settings`); null si falta. */
  companyRuc(): Promise<string | null>;
  supplierByRuc(ruc: string): Promise<SupplierRef | null>;
  supplierById(id: string): Promise<SupplierRef | null>;
  orderForMatch(id: string): Promise<OrderForMatch | null>;
  /** Tipo de detracción vigente en esa fecha por su código SUNAT. */
  detractionRule(code: string, on: IsoDate): Promise<DetractionRule | null>;
  /** Política `invoice_match_tolerance` vigente. */
  matchTolerance(on: IsoDate): Promise<MatchTolerance>;
  /** Política `detraction_deposit_business_days` vigente (por defecto 5). */
  detractionDepositBusinessDays(on: IsoDate): Promise<number>;
  /** Suma días hábiles con los feriados de la tabla `holidays`. */
  addBusinessDays(start: IsoDate, days: number): Promise<IsoDate>;
  /** Tipo de cambio venta SUNAT de esa fecha (o el último anterior), con 6 decimales. */
  exchangeRate(on: IsoDate): Promise<string | null>;
  /** Categoría de gasto activa por su código; null si no existe. */
  expenseCategoryByCode(code: string): Promise<{ readonly id: string } | null>;
}

// ─── Consultas ───────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
}

export interface InvoiceFilter {
  readonly q: string | null;
  readonly status: InvoiceStatus | null;
  readonly matchStatus: InvoiceMatchStatus | null;
  readonly supplierId: string | null;
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface InvoiceRow {
  readonly id: string;
  readonly number: string;
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly purchaseOrder: { readonly id: string; readonly number: string } | null;
  readonly issueDate: IsoDate;
  readonly receivedAt: string;
  readonly currency: string;
  readonly totalCents: number;
  readonly netToPayCents: number;
  readonly paymentForm: 'contado' | 'credito';
  readonly status: InvoiceStatus;
  readonly matchStatus: InvoiceMatchStatus;
  readonly approval: string | null;
  readonly conformityDeadline: IsoDate | null;
  readonly version: number;
}

export interface InvoiceView extends Omit<InvoiceRow, 'number'> {
  readonly number: string;
  readonly series: string;
  readonly correlative: string;
  readonly dueDate: IsoDate | null;
  readonly taxPeriod: string;
  readonly exchangeRate: string | null;
  readonly taxableBaseCents: number;
  readonly igvCents: number;
  readonly nonTaxableCents: number;
  readonly iscCents: number;
  readonly icbperCents: number;
  readonly otherTaxesCents: number;
  /** pending | presumed (venció el plazo sin disconformidad) | disconformity | null (contado). */
  readonly conformity: string | null;
  readonly disconformityAt: string | null;
  readonly disconformityReason: string | null;
  readonly approvalRequestId: string | null;
  readonly statusReason: string | null;
  readonly notes: string | null;
  readonly createdBy: { readonly id: string; readonly name: string } | null;
  readonly cancelledAt: string | null;
  readonly lines: {
    readonly lineNumber: number;
    readonly description: string;
    readonly quantity: string;
    readonly unitPrice: string;
    readonly taxableBaseCents: number;
    readonly igvCents: number;
    readonly totalCents: number;
    readonly affectationCode: string | null;
    readonly variant: { readonly id: string; readonly sku: string } | null;
    readonly purchaseOrderLineId: string | null;
    readonly match: {
      readonly result: string;
      readonly priceDifferenceCents: number | null;
      readonly quantityDifference: string | null;
    } | null;
  }[];
  readonly payable: {
    readonly id: string;
    readonly netToPayCents: number;
    readonly paidCents: number;
    readonly status: PayableStatus;
    readonly holdReason: string | null;
    readonly installments: {
      readonly number: number;
      readonly dueDate: IsoDate;
      readonly amountCents: number;
      readonly paidCents: number;
      readonly status: PayableStatus;
    }[];
  };
  readonly detraction: DetractionRow | null;
  readonly files: { readonly fileId: string; readonly kind: string }[];
}

export interface PayableFilter {
  readonly status: PayableStatus | null;
  readonly supplierId: string | null;
  readonly currency: string | null;
  /** Solo con cuotas vencidas a hoy (Lima) y por pagar. */
  readonly overdue: boolean;
  readonly dueTo: IsoDate | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface PayableRow {
  readonly id: string;
  readonly supplier: { readonly id: string; readonly legalName: string };
  readonly invoice: { readonly id: string; readonly number: string } | null;
  readonly currency: string;
  readonly totalCents: number;
  readonly netToPayCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  readonly status: PayableStatus;
  readonly holdReason: string | null;
  readonly nextDueDate: IsoDate | null;
}

export interface AgingBucket {
  readonly currency: string;
  readonly notDueCents: number;
  readonly days1To30Cents: number;
  readonly days31To60Cents: number;
  readonly days61To90Cents: number;
  readonly over90Cents: number;
  readonly onHoldCents: number;
}

export interface DetractionFilter {
  /** `overdue` = pendiente con el plazo vencido a hoy (Lima). */
  readonly status: DetractionStatus | 'overdue' | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface DetractionRow {
  readonly id: string;
  readonly invoice: { readonly id: string; readonly number: string; readonly version: number };
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly code: string;
  readonly ratePercent: string;
  readonly baseAmountCents: number;
  readonly amountCents: number;
  readonly dueDate: IsoDate;
  /** pending | deposited | overdue (pendiente y vencida a hoy). */
  readonly status: string;
  readonly depositedAt: IsoDate | null;
  readonly certificateNumber: string | null;
  readonly depositAccount: string | null;
}

export interface PayablesQueries {
  invoices(filter: InvoiceFilter): Promise<Page<InvoiceRow>>;
  invoice(id: string, today: IsoDate): Promise<InvoiceView | null>;
  payables(filter: PayableFilter, today: IsoDate): Promise<Page<PayableRow>>;
  aging(today: IsoDate): Promise<AgingBucket[]>;
  detractions(filter: DetractionFilter, today: IsoDate): Promise<Page<DetractionRow>>;
}

export type { SupplierInvoiceProps };

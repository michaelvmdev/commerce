import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';
import {
  type Allocation,
  type CustomerReceipt,
  type CustomerReceiptProps,
  type DunningCandidate,
  type DunningStep,
  type OpenInstallment,
  type ReceiptStatus,
  type ValidCollectionAction,
} from '../domain/customer-collections';
import { type Page } from './ports';

export const CUSTOMER_COLLECTIONS = Symbol('CustomerCollections');
export const COLLECTIONS_READ_MODEL = Symbol('CollectionsReadModel');
export const BANCARIZACION_THRESHOLD = Symbol('BancarizacionThreshold');

export interface AppliedReceipt {
  readonly receipt: CustomerReceiptProps;
  readonly status: ReceiptStatus;
  readonly allocations: readonly Allocation[];
}

export interface DunningTarget extends DunningCandidate {
  readonly invoiceNumber: string;
  readonly customerName: string;
  readonly email: string | null;
  readonly balanceCents: number;
}

/** Cobros de clientes B2B, su aplicación a cuotas y la cobranza (doc 15 §6.2, §8.2 y §8.4). */
export interface CustomerCollections {
  /** `COB-000001` de `customer_receipt_number_seq`. */
  nextReceiptNumber(): Promise<string>;
  /** Guarda el cobro: cliente B2B y cuenta de la empresa activa en soles (422 si no). */
  createReceipt(receipt: CustomerReceipt): Promise<Result<void, DomainError>>;
  findReceipt(id: string): Promise<CustomerReceipt | null>;
  /**
   * En **una transacción**: bloquea el cobro (versión), lo identifica si llega `customerId` (cliente
   * B2B), bloquea las cuotas abiertas del cliente y aplica lo que decide `plan`: sube lo pagado de
   * cada cuota y su cuenta y lo aplicado del cobro.
   */
  applyReceipt(input: {
    readonly receiptId: string;
    readonly expectedVersion: number;
    readonly customerId: string | null;
    readonly plan: (
      receipt: CustomerReceipt,
      open: readonly OpenInstallment[],
    ) => Result<Allocation[], DomainError>;
  }): Promise<Result<AppliedReceipt, DomainError>>;
  /** ¿Le queda alguna cuota vencida hace `offsetDays` días o más? */
  hasDebtOverdueBy(customerId: string, today: IsoDate, offsetDays: number): Promise<boolean>;
  /** Cuenta por cobrar de un cliente con su saldo, o null. */
  customerReceivable(id: string): Promise<{ customerId: string; balanceCents: number } | null>;
  recordAction(input: {
    readonly id: string;
    readonly receivableId: string;
    readonly customerId: string;
    readonly action: ValidCollectionAction;
    readonly performedByUserId: string;
    readonly performedAt: Date;
  }): Promise<void>;
  /** Pasos de la política de cobranza por defecto (activa). */
  dunningSteps(): Promise<DunningStep[]>;
  /** Cuentas con saldo y su cuota impaga más antigua. */
  dunningTargets(limit: number): Promise<DunningTarget[]>;
  /** Claves `dunningKey` ya hechas de esas cuentas. */
  doneDunning(receivableIds: readonly string[]): Promise<Set<string>>;
  /** Registra el paso hecho por el Cron; false si ya estaba (índice único). */
  recordDunning(input: {
    readonly id: string;
    readonly receivableId: string;
    readonly customerId: string;
    readonly step: DunningStep;
    readonly result: string;
    readonly performedAt: Date;
  }): Promise<boolean>;
  /** Clientes retenidos por cobranza (`credit_hold`). */
  customersOnHold(): Promise<string[]>;
}

/** Umbral de bancarización vigente en soles (céntimos), o null. */
export interface BancarizacionThreshold {
  penCents(on: IsoDate): Promise<number | null>;
}

// ─── Lectura ────────────────────────────────────────────────────────────────

export interface CustomerReceivableFilter {
  readonly q: string | null;
  readonly status: string | null;
  readonly customerId: string | null;
  readonly overdue: boolean;
  readonly today: IsoDate;
  readonly page: number;
  readonly pageSize: number;
}

export interface CustomerReceivableRow {
  readonly id: string;
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly salesOrderNumber: string | null;
  readonly customer: { readonly id: string; readonly name: string; readonly documentNumber: string };
  readonly issueDate: IsoDate;
  readonly dueDate: IsoDate;
  readonly currency: string;
  readonly totalCents: number;
  readonly withheldCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  readonly status: string;
  /** Días de vencida la cuota impaga más antigua (0 si no hay vencidas). */
  readonly daysOverdue: number;
}

export interface CustomerReceivableDetail extends CustomerReceivableRow {
  readonly installments: readonly {
    readonly id: string;
    readonly number: number;
    readonly dueDate: IsoDate;
    readonly amountCents: number;
    readonly paidCents: number;
    readonly balanceCents: number;
    readonly status: string;
    readonly applications: readonly {
      readonly receiptId: string;
      readonly receiptNumber: string;
      readonly amountCents: number;
      readonly appliedAt: Date;
    }[];
  }[];
  readonly actions: readonly {
    readonly id: string;
    readonly action: string;
    readonly channel: string;
    readonly contactName: string | null;
    readonly result: string | null;
    readonly promiseDate: IsoDate | null;
    readonly promiseAmountCents: number | null;
    /** null = el Cron de cobranza. */
    readonly performedBy: { readonly id: string; readonly name: string } | null;
    readonly dunningOffsetDays: number | null;
    readonly performedAt: Date;
  }[];
}

export interface AgingRow {
  readonly customerId: string;
  readonly customerName: string;
  readonly documentNumber: string;
  readonly current: number;
  readonly d1_30: number;
  readonly d31_60: number;
  readonly d61_90: number;
  readonly over_90: number;
  readonly totalCents: number;
}

export interface AgingReport {
  readonly date: IsoDate;
  readonly customers: readonly AgingRow[];
  readonly totals: Omit<AgingRow, 'customerId' | 'customerName' | 'documentNumber'>;
}

export interface ReceiptFilter {
  readonly q: string | null;
  readonly status: string | null;
  readonly customerId: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface ReceiptRow {
  readonly id: string;
  readonly number: string;
  readonly customer: { readonly id: string; readonly name: string; readonly documentNumber: string } | null;
  readonly bankAccount: {
    readonly id: string;
    readonly bankName: string;
    readonly accountNumber: string;
  } | null;
  readonly medium: string;
  readonly operationNumber: string | null;
  readonly receiptDate: IsoDate;
  readonly amountCents: number;
  readonly appliedCents: number;
  readonly availableCents: number;
  readonly status: string;
  readonly version: number;
}

export interface ReceiptDetail extends ReceiptRow {
  readonly notes: string | null;
  readonly createdBy: { readonly id: string; readonly name: string } | null;
  readonly createdAt: Date;
  readonly applications: readonly {
    readonly installmentId: string;
    readonly receivableId: string;
    readonly invoiceNumber: string;
    readonly installmentNumber: number;
    readonly amountCents: number;
    readonly appliedAt: Date;
  }[];
}

export interface CollectionsReadModel {
  listReceivables(filter: CustomerReceivableFilter): Promise<Page<CustomerReceivableRow>>;
  getReceivable(id: string, today: IsoDate): Promise<CustomerReceivableDetail | null>;
  aging(today: IsoDate): Promise<AgingReport>;
  listReceipts(filter: ReceiptFilter): Promise<Page<ReceiptRow>>;
  getReceipt(id: string): Promise<ReceiptDetail | null>;
}

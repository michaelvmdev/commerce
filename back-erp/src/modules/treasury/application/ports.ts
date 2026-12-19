import { type IsoDate } from '@commerce/peru';

import { type CompanyBankAccountProps } from '../domain/company-bank-account';
import {
  type BatchStatus,
  type InstallmentCandidate,
  type InstallmentState,
  type PaymentBatch,
  type PaymentStatus,
  type SourceAccount,
} from '../domain/payment-batch';

export const PAYMENT_BATCH_REPOSITORY = Symbol('PAYMENT_BATCH_REPOSITORY');
export const COMPANY_BANK_ACCOUNTS = Symbol('COMPANY_BANK_ACCOUNTS');
export const TREASURY_DIRECTORY = Symbol('TREASURY_DIRECTORY');
export const TREASURY_QUERIES = Symbol('TREASURY_QUERIES');

/** `installment_changed`: otro lote o un pago tomó la cuota mientras tanto. */
export type BatchWriteOutcome = 'saved' | 'version_mismatch' | 'installment_changed';

export interface PaymentBatchRepository {
  findById(id: string): Promise<PaymentBatch | null>;
  /** Bloquea las cuotas y vuelve a comprobar que lo asignado no supera su saldo libre. */
  create(batch: PaymentBatch): Promise<BatchWriteOutcome>;
  /**
   * Guarda con la versión esperada. Con `sentPaymentId`, aplica ese pago a sus cuotas y cuentas
   * por pagar en la misma transacción.
   */
  save(
    batch: PaymentBatch,
    expectedVersion: number,
    sentPaymentId: string | null,
  ): Promise<BatchWriteOutcome>;
}

export interface CompanyBankAccounts {
  findById(id: string): Promise<CompanyBankAccountProps | null>;
  /** `duplicate` si el número de cuenta ya existe. */
  create(account: CompanyBankAccountProps): Promise<'created' | 'duplicate'>;
  update(account: CompanyBankAccountProps): Promise<void>;
}

export interface TreasuryDirectory {
  sourceAccount(id: string): Promise<SourceAccount | null>;
  /** Cuotas pedidas con su saldo, lo reservado por otros lotes y la cuenta del proveedor en esa moneda. */
  candidates(installmentIds: readonly string[], currency: string): Promise<Map<string, InstallmentCandidate>>;
  installmentStates(installmentIds: readonly string[]): Promise<Map<string, InstallmentState>>;
  supplierNames(supplierIds: readonly string[]): Promise<Map<string, string>>;
  nextBatchNumber(): Promise<string>;
  nextPaymentNumbers(count: number): Promise<string[]>;
  /** Umbral de bancarización vigente en la moneda, en céntimos (doc 14 §9.1). */
  bancarizationThresholdCents(currency: string, on: IsoDate): Promise<number | null>;
  /** Último tipo de cambio venta SUNAT del dólar hasta esa fecha. */
  exchangeRate(on: IsoDate): Promise<string | null>;
}

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
}

export interface BankAccountView extends CompanyBankAccountProps {
  readonly sourceOfBatches: number;
}

export interface InstallmentFilter {
  readonly currency: string | null;
  readonly supplierId: string | null;
  readonly dueTo: IsoDate | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface InstallmentToPay {
  readonly installmentId: string;
  readonly number: number;
  readonly dueDate: IsoDate;
  readonly overdue: boolean;
  readonly currency: string;
  readonly amountCents: number;
  readonly paidCents: number;
  readonly reservedCents: number;
  readonly availableCents: number;
  readonly invoice: { readonly id: string; readonly number: string; readonly totalCents: number };
  readonly supplier: { readonly id: string; readonly legalName: string; readonly status: string };
  /** Tiene una cuenta verificada y activa en la moneda de la cuota. */
  readonly payableToAccount: boolean;
}

export interface BatchFilter {
  readonly status: BatchStatus | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface BatchRow {
  readonly id: string;
  readonly number: string;
  readonly status: BatchStatus;
  readonly currency: string;
  readonly scheduledDate: IsoDate;
  readonly totalCents: number;
  readonly payments: number;
  readonly sourceAccount: {
    readonly id: string;
    readonly bankName: string;
    readonly accountNumber: string;
  } | null;
  readonly preparedBy: { readonly id: string; readonly name: string } | null;
  readonly createdAt: string;
  readonly version: number;
}

export interface PaymentView {
  readonly id: string;
  readonly number: string;
  readonly status: PaymentStatus;
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly supplierAccount: {
    readonly id: string;
    readonly bankName: string;
    readonly accountNumber: string;
    readonly cci: string | null;
    readonly holderName: string;
  } | null;
  readonly amountCents: number;
  readonly currency: string;
  readonly medium: string | null;
  readonly operationNumber: string | null;
  readonly paymentDate: IsoDate | null;
  readonly exchangeRate: string | null;
  readonly bankFeeCents: number;
  readonly failureReason: string | null;
  readonly allocations: readonly {
    readonly installmentId: string;
    readonly installmentNumber: number;
    readonly dueDate: IsoDate;
    readonly invoice: { readonly id: string; readonly number: string };
    readonly amountCents: number;
  }[];
}

export interface BatchView extends BatchRow {
  readonly statusReason: string | null;
  readonly notes: string | null;
  readonly approvalRequestId: string | null;
  readonly approvedAt: string | null;
  readonly executedAt: string | null;
  readonly cancelledAt: string | null;
  readonly paymentList: readonly PaymentView[];
}

export interface PaymentFilter {
  readonly supplierId: string | null;
  readonly status: PaymentStatus | null;
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface PaymentRow {
  readonly id: string;
  readonly number: string;
  readonly status: PaymentStatus;
  readonly batch: { readonly id: string; readonly number: string } | null;
  readonly supplier: { readonly id: string; readonly legalName: string };
  readonly currency: string;
  readonly amountCents: number;
  readonly medium: string | null;
  readonly operationNumber: string | null;
  readonly paymentDate: IsoDate | null;
}

export interface TreasuryQueries {
  bankAccounts(): Promise<BankAccountView[]>;
  installmentsToPay(filter: InstallmentFilter, today: IsoDate): Promise<Page<InstallmentToPay>>;
  batches(filter: BatchFilter): Promise<Page<BatchRow>>;
  batch(id: string): Promise<BatchView | null>;
  payments(filter: PaymentFilter): Promise<Page<PaymentRow>>;
}

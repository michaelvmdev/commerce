import { type BillingDocType, type InvoiceStatus } from '../domain/invoice';

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface InvoiceFilter {
  /** Serie-número, nombre o documento del cliente. */
  readonly text: string | null;
  readonly docType: BillingDocType | null;
  readonly status: InvoiceStatus | null;
  readonly salesOrderId: string | null;
  /** Fechas de emisión (Lima), inclusivas. */
  readonly from: string | null;
  readonly to: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface InvoiceRow {
  readonly id: string;
  readonly docType: BillingDocType;
  readonly series: string;
  readonly number: number;
  readonly fullNumber: string;
  readonly issueDate: string;
  readonly status: InvoiceStatus;
  readonly customerName: string;
  readonly customerDocument: string;
  readonly currency: string;
  readonly totalCents: number;
  readonly igvCents: number;
  readonly salesOrder: { readonly id: string; readonly number: string } | null;
  /** Comprobante que modifica (notas). */
  readonly reference: string | null;
  readonly retryCount: number;
  readonly lastError: string | null;
}

export interface InvoiceDetail extends InvoiceRow {
  readonly sunatDocCode: string;
  readonly customer: {
    readonly documentType: string;
    readonly documentNumber: string;
    readonly name: string;
    readonly address: string | null;
    readonly email: string | null;
  };
  readonly totals: {
    readonly taxableBaseCents: number;
    readonly exemptCents: number;
    readonly unaffectedCents: number;
    readonly freeCents: number;
    readonly igvCents: number;
    readonly totalDiscountCents: number;
    readonly totalCents: number;
  };
  readonly referenceInvoice: {
    readonly id: string;
    readonly fullNumber: string;
    readonly status: string;
  } | null;
  readonly noteReasonCode: string | null;
  readonly noteReason: string | null;
  readonly pse: {
    readonly provider: string | null;
    readonly externalId: string | null;
    readonly responseCode: string | null;
    readonly responseMessage: string | null;
    readonly hashCode: string | null;
    readonly qrText: string | null;
    readonly pdfUrl: string | null;
    readonly xmlUrl: string | null;
    readonly cdrUrl: string | null;
  };
  readonly issuedAt: Date | null;
  readonly sentAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly nextAttemptAt: Date | null;
  readonly lines: {
    readonly lineNumber: number;
    readonly sku: string | null;
    readonly description: string;
    readonly uomCode: string;
    readonly quantity: number;
    /** Sin y con IGV, en soles con 6 decimales (como el XML). */
    readonly unitValue: string;
    readonly unitPrice: string;
    readonly discountCents: number;
    readonly taxableBaseCents: number;
    readonly igvCents: number;
    readonly totalCents: number;
    readonly igvAffectationCode: string;
    readonly isFree: boolean;
    readonly referenceUnitValue: string | null;
  }[];
  /** Notas de crédito o débito que lo modifican. */
  readonly notes: {
    readonly id: string;
    readonly fullNumber: string;
    readonly status: InvoiceStatus;
    readonly totalCents: number;
  }[];
  readonly history: {
    readonly status: InvoiceStatus;
    readonly code: string | null;
    readonly message: string | null;
    readonly occurredAt: Date;
  }[];
  readonly version: number;
}

export interface BillingReadModel {
  invoices(filter: InvoiceFilter): Promise<Page<InvoiceRow>>;
  invoice(id: string): Promise<InvoiceDetail | null>;
}

export const BILLING_READ_MODEL = Symbol('BillingReadModel');

/** `B001-00000123` (SUNAT admite hasta 8 dígitos de correlativo). */
export function formatInvoiceNumber(series: string, number: number): string {
  return `${series}-${String(number).padStart(8, '0')}`;
}

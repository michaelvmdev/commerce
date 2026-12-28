export interface InvoiceRow {
  readonly id: string;
  readonly docType: string;
  readonly fullNumber: string;
  readonly issueDate: string;
  readonly status: string;
  readonly customerName: string;
  readonly customerDocument: string;
  readonly currency: string;
  readonly totalCents: number;
  readonly igvCents: number;
  readonly salesOrder: { readonly id: string; readonly number: string } | null;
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
    readonly pdfUrl: string | null;
    readonly xmlUrl: string | null;
    readonly cdrUrl: string | null;
  };
  readonly issuedAt: string | null;
  readonly sentAt: string | null;
  readonly acceptedAt: string | null;
  readonly nextAttemptAt: string | null;
  readonly lines: readonly {
    readonly lineNumber: number;
    readonly sku: string | null;
    readonly description: string;
    readonly uomCode: string;
    readonly quantity: number;
    readonly unitPrice: string;
    readonly discountCents: number;
    readonly taxableBaseCents: number;
    readonly igvCents: number;
    readonly totalCents: number;
    readonly igvAffectationCode: string;
    readonly isFree: boolean;
  }[];
  readonly notes: readonly {
    readonly id: string;
    readonly fullNumber: string;
    readonly status: string;
    readonly totalCents: number;
  }[];
  readonly history: readonly {
    readonly status: string;
    readonly code: string | null;
    readonly message: string | null;
    readonly occurredAt: string;
  }[];
  readonly version: number;
}

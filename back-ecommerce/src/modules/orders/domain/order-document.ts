/** Comprobante electrónico del pedido emitido por el ERP (proyección de `InvoiceIssued`). */
export interface OrderDocument {
  readonly id: string;
  readonly orderId: string;
  readonly docType: 'boleta' | 'factura' | 'nota_credito' | 'nota_debito';
  readonly series: string;
  readonly number: number;
  readonly issuedAt: Date;
  readonly totalCents: number;
  readonly sunatStatus: 'accepted' | 'observed';
  readonly pdfUrl: string | null;
  readonly xmlUrl: string | null;
}

/** Número completo del comprobante como en su representación impresa: serie y correlativo de 8 dígitos. */
export const documentFullNumber = (document: { readonly series: string; readonly number: number }): string =>
  `${document.series}-${String(document.number).padStart(8, '0')}`;

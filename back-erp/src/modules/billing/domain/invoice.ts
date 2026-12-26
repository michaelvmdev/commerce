import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { roundHalfUpDiv, type IsoDate } from '@commerce/peru';

/**
 * Comprobante electrónico SUNAT (doc 10 §2, doc 15 §5). Nace con su serie y correlativo
 * definitivos (asignados en la misma transacción, sin huecos) en estado `queued` y se envía al
 * PSE/OSE detrás del puerto `ElectronicInvoicing`:
 *
 * `queued` → (`sent`: el PSE lo recibió y espera a SUNAT) → `accepted` | `observed` | `rejected`.
 * Un comprobante aceptado se anula con una nota de crédito; cuando esa nota es aceptada, el
 * original pasa a `voided`. Sus montos nunca cambian (además lo impide un trigger de la BD).
 */
export type BillingDocType = 'factura' | 'boleta' | 'nota_credito' | 'nota_debito';
export type InvoiceStatus = 'queued' | 'sent' | 'accepted' | 'observed' | 'rejected' | 'voided';
export type TaxCategory = 'gravado' | 'exonerado' | 'inafecto';
export type CustomerDocumentType = 'dni' | 'ce' | 'ruc' | 'passport';
export type BillingChannel = 'ecommerce' | 'b2b' | 'marketplace' | 'pos';
export type PaymentForm = 'contado' | 'credito';

/** Catálogo 01 de SUNAT (tipo de documento). */
export const SUNAT_DOC_CODES: Readonly<Record<BillingDocType, string>> = {
  factura: '01',
  boleta: '03',
  nota_credito: '07',
  nota_debito: '08',
};

/** Catálogo 09 de SUNAT (motivos de nota de crédito) que usa el sistema. */
export const CREDIT_NOTE_REASONS = {
  '01': 'Anulación de la operación',
  '04': 'Descuento global',
  '06': 'Devolución total',
  '07': 'Devolución por ítem',
} as const;
export type CreditNoteReasonCode = keyof typeof CREDIT_NOTE_REASONS;

/**
 * Motivo de las notas por un **monto** sin devolución de productos: el reembolso manual (una
 * compensación, un ajuste de precio) y el saldo de una anulación cuando ya hubo notas parciales
 * (la anulación 01 solo puede ser por el total). ⚠️ Validar con el contador (04 o 09).
 */
export const AMOUNT_CREDIT_REASON: CreditNoteReasonCode = '04';

/** Lo que aún se puede acreditar de una línea cobrada del comprobante. */
export interface CreditableLine {
  readonly line: InvoiceLine;
  readonly totalCents: number;
  readonly taxCents: number;
}

/** Reintentos automáticos de envío al PSE; después solo a mano. */
export const MAX_SUBMISSION_ATTEMPTS = 10;
const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 3_600_000;

/** Catálogo 07 de SUNAT: venta onerosa y, para regalos, bonificación / transferencia gratuita. */
const AFFECTATION_CODES: Readonly<Record<TaxCategory, { sale: string; free: string }>> = {
  gravado: { sale: '10', free: '15' },
  exonerado: { sale: '20', free: '21' },
  inafecto: { sale: '30', free: '31' },
};

/** 1 sol = 1 000 000 micros: precio y valor unitario con 6 decimales, como pide el XML. */
const MICROS_PER_CENT = 10_000;

// ─── Lo que se factura: el pedido de venta ─────────────────────────────────

export interface BillableOrderLine {
  readonly salesOrderLineId: string;
  /** Id de la línea en el canal (para ubicar lo que devolvió el e-commerce), o null. */
  readonly externalLineId: string | null;
  readonly variantId: string;
  readonly sku: string;
  readonly description: string;
  readonly quantity: number;
  /** Precio unitario de lista con IGV. */
  readonly unitPriceCents: number;
  /** Con IGV (promociones de producto y de pedido ya prorrateadas). */
  readonly discountCents: number;
  /** Total de la línea con IGV, tras descuentos. */
  readonly totalCents: number;
  readonly taxCategory: TaxCategory;
  readonly taxCents: number;
  readonly isGift: boolean;
  readonly referenceUnitPriceCents: number | null;
}

export interface InvoiceCustomer {
  readonly documentType: CustomerDocumentType;
  readonly documentNumber: string;
  readonly name: string;
  readonly address: string | null;
  readonly email: string | null;
}

export interface BillableOrder {
  readonly salesOrderId: string;
  readonly channel: BillingChannel;
  /** Id del pedido en el canal (para avisarle al e-commerce). */
  readonly externalOrderId: string;
  readonly currency: string;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly customer: InvoiceCustomer;
  /** Método de envío cobrado (va al comprobante como servicio si cuesta algo); null en la venta directa. */
  readonly shipping: {
    readonly methodName: string;
    readonly priceCents: number;
    readonly discountCents: number;
  } | null;
  /** IGV de todo el pedido (líneas + envío). */
  readonly taxCents: number;
  readonly lines: readonly BillableOrderLine[];
}

// ─── El comprobante ────────────────────────────────────────────────────────

export interface InvoiceLine {
  readonly lineNumber: number;
  readonly salesOrderLineId: string | null;
  readonly variantId: string | null;
  readonly sku: string | null;
  readonly description: string;
  /** Catálogo 03: `NIU` bienes, `ZZ` servicios (el envío). */
  readonly uomCode: 'NIU' | 'ZZ';
  readonly quantity: number;
  /** Valor unitario sin IGV, en millonésimas de sol. */
  readonly unitValueMicros: number;
  /** Precio unitario con IGV, en millonésimas de sol. */
  readonly unitPriceMicros: number;
  /** Descuento sobre el valor (sin IGV). */
  readonly discountCents: number;
  readonly taxableBaseCents: number;
  readonly igvCents: number;
  readonly totalCents: number;
  readonly igvAffectationCode: string;
  readonly isFree: boolean;
  /** Valor referencial unitario sin IGV de una entrega gratuita (millonésimas de sol). */
  readonly referenceUnitValueMicros: number | null;
}

export interface InvoiceTotals {
  /** Operaciones gravadas (base imponible). */
  readonly taxableBaseCents: number;
  readonly exemptCents: number;
  readonly unaffectedCents: number;
  /** Operaciones gratuitas a valor referencial (no suman al total). */
  readonly freeCents: number;
  readonly igvCents: number;
  readonly totalDiscountCents: number;
  readonly totalCents: number;
}

export interface InvoiceReference {
  readonly invoiceId: string;
  readonly docType: BillingDocType;
  readonly series: string;
  readonly number: number;
  readonly issueDate: IsoDate;
}

export interface InvoiceOrigin {
  readonly salesOrderId: string | null;
  readonly channel: BillingChannel | null;
  readonly externalOrderId: string | null;
}

/** Lo que respondió el PSE/OSE (y SUNAT) sobre el comprobante. */
export interface PseRecord {
  readonly provider: string | null;
  readonly externalId: string | null;
  readonly responseCode: string | null;
  readonly responseMessage: string | null;
  readonly hashCode: string | null;
  readonly qrText: string | null;
  readonly pdfUrl: string | null;
  readonly xmlUrl: string | null;
  readonly cdrUrl: string | null;
}

export interface PseAcknowledgement {
  readonly provider: string;
  readonly externalId: string;
  readonly code: string | null;
  readonly message: string | null;
  readonly hashCode: string | null;
  readonly qrText: string | null;
  readonly pdfUrl: string | null;
  readonly xmlUrl: string | null;
  readonly cdrUrl: string | null;
}

/** Resultado de enviar (o consultar) un comprobante en el PSE. */
export type SubmissionOutcome =
  | { readonly kind: 'accepted' | 'observed'; readonly ack: PseAcknowledgement }
  /** Recibido por el PSE; SUNAT aún no responde (p. ej. boletas por resumen diario). */
  | { readonly kind: 'pending'; readonly provider: string; readonly externalId: string }
  | {
      readonly kind: 'rejected';
      readonly provider: string;
      readonly externalId: string | null;
      readonly code: string;
      readonly message: string;
    }
  /** Falla transitoria (red, PSE caído, datos de la empresa faltantes): se reintenta. */
  | { readonly kind: 'failed'; readonly message: string };

/** Cuota declarada en la factura al crédito (son las cuotas de la cuenta por cobrar, doc 15 §5.2). */
export interface InvoiceInstallment {
  readonly number: number;
  readonly dueDate: IsoDate;
  readonly amountCents: number;
}

/**
 * Forma de pago del comprobante (doc 15 §5.2): al crédito lleva el **monto neto pendiente**
 * (total − retención del IGV que nos practicará el cliente) y sus cuotas; su omisión invalida la
 * factura. La retención anticipada también se guarda al contado (la usa la cuenta por cobrar).
 */
export interface InvoicePayment {
  readonly form: PaymentForm;
  readonly netPendingCents: number | null;
  readonly withholdingCents: number;
  readonly installments: readonly InvoiceInstallment[];
}

export const CASH_PAYMENT: InvoicePayment = {
  form: 'contado',
  netPendingCents: null,
  withholdingCents: 0,
  installments: [],
};

/** Parámetros vigentes de la retención del IGV (`tax_parameters`). */
export interface WithholdingRule {
  readonly rateBasisPoints: number;
  /** Solo operaciones **mayores** a este monto con IGV. */
  readonly minAmountCents: number;
}

/**
 * Retención del IGV que nos practicará un cliente agente de retención (doc 15 §9.1): el 3 % del
 * total en operaciones gravadas mayores a S/ 700. ⚠️ No aplica si la empresa es buen
 * contribuyente (flag aún pendiente en `settings`): validar con el contador.
 */
export function anticipatedWithholding(input: {
  readonly isWithholdingAgent: boolean;
  readonly totalCents: number;
  readonly igvCents: number;
  readonly rule: WithholdingRule | null;
}): number {
  if (!input.isWithholdingAgent || input.igvCents <= 0 || input.rule === null) return 0;
  if (input.totalCents <= input.rule.minAmountCents) return 0;
  return roundHalfUpDiv(input.totalCents * input.rule.rateBasisPoints, 10_000);
}

function plusDays(date: IsoDate, days: number): IsoDate {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10) as IsoDate;
}

export interface InvoiceStatusEvent {
  readonly status: InvoiceStatus;
  readonly code: string | null;
  readonly message: string | null;
  readonly occurredAt: Date;
}

export interface InvoiceProps {
  readonly id: string;
  readonly docType: BillingDocType;
  readonly series: string;
  readonly number: number;
  readonly issueDate: IsoDate;
  readonly issuedAt: Date;
  readonly currency: string;
  readonly customer: InvoiceCustomer;
  readonly origin: InvoiceOrigin;
  readonly lines: readonly InvoiceLine[];
  readonly totals: InvoiceTotals;
  readonly reference: InvoiceReference | null;
  readonly noteReasonCode: CreditNoteReasonCode | null;
  readonly noteReason: string | null;
  /** Id del reembolso del e-commerce que originó una nota parcial (idempotencia), o null. */
  readonly externalReference: string | null;
  /** Despacho que factura (venta directa: una factura por despacho, doc 15 §5.3), o null. */
  readonly shipmentId: string | null;
  readonly payment: InvoicePayment;
  readonly status: InvoiceStatus;
  readonly pse: PseRecord;
  readonly retryCount: number;
  readonly lastError: string | null;
  readonly nextAttemptAt: Date | null;
  readonly sentAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly version: number;
}

export interface Numbering {
  readonly series: string;
  readonly number: number;
}

const EMPTY_PSE: PseRecord = {
  provider: null,
  externalId: null,
  responseCode: null,
  responseMessage: null,
  hashCode: null,
  qrText: null,
  pdfUrl: null,
  xmlUrl: null,
  cdrUrl: null,
};

export class Invoice {
  private statusEvents: InvoiceStatusEvent[] = [];

  private constructor(private props: InvoiceProps) {}

  static fromSnapshot(props: InvoiceProps): Invoice {
    return new Invoice(props);
  }

  /** Boleta o factura de un pedido pagado (doc 15 §5.1: se emite al confirmarse el pago). */
  static issueForOrder(input: {
    readonly id: string;
    readonly numbering: Numbering;
    readonly order: BillableOrder;
    readonly igvRateBasisPoints: number;
    readonly issueDate: IsoDate;
    readonly now: Date;
  }): Result<Invoice, DomainError> {
    const { order } = input;
    const customer = checkCustomer(order.invoiceKind, order.customer);
    if (!customer.ok) return customer;
    const built = buildLines(order, input.igvRateBasisPoints);
    if (!built.ok) return built;
    const invoice = new Invoice({
      id: input.id,
      docType: order.invoiceKind,
      series: input.numbering.series,
      number: input.numbering.number,
      issueDate: input.issueDate,
      issuedAt: input.now,
      currency: order.currency,
      customer: customer.value,
      origin: {
        salesOrderId: order.salesOrderId,
        channel: order.channel,
        externalOrderId: order.externalOrderId,
      },
      lines: built.value.lines,
      totals: built.value.totals,
      reference: null,
      noteReasonCode: null,
      noteReason: null,
      externalReference: null,
      shipmentId: null,
      payment: CASH_PAYMENT,
      status: 'queued',
      pse: EMPTY_PSE,
      retryCount: 0,
      lastError: null,
      nextAttemptAt: input.now,
      sentAt: null,
      acceptedAt: null,
      version: 0,
    });
    invoice.statusEvents.push({ status: 'queued', code: null, message: null, occurredAt: input.now });
    return ok(invoice);
  }

  /**
   * Factura de un despacho de venta directa (doc 15 §5.3: una por despacho, emitida al salir la
   * mercadería; al contado se asume el cobro contra entrega —los anticipos están pendientes—).
   * Con plazo, va al **crédito** con el monto neto pendiente y una cuota que vence a los días del
   * plazo desde la emisión.
   */
  static issueForShipment(input: {
    readonly id: string;
    readonly numbering: Numbering;
    readonly order: BillableOrder;
    readonly shipmentId: string;
    readonly termsDays: number;
    readonly isWithholdingAgent: boolean;
    readonly withholding: WithholdingRule | null;
    readonly igvRateBasisPoints: number;
    readonly issueDate: IsoDate;
    readonly now: Date;
  }): Result<Invoice, DomainError> {
    if (input.order.invoiceKind !== 'factura') {
      return err(DomainError.validation('billing.invalid_customer', 'La venta directa se factura con RUC'));
    }
    if (!Number.isInteger(input.termsDays) || input.termsDays < 0 || input.termsDays > 365) {
      return err(DomainError.validation('billing.invalid_terms', 'El plazo de pago va de 0 a 365 días'));
    }
    const issued = Invoice.issueForOrder(input);
    if (!issued.ok) return issued;
    const invoice = issued.value;
    const totals = invoice.props.totals;
    const withholdingCents = anticipatedWithholding({
      isWithholdingAgent: input.isWithholdingAgent,
      totalCents: totals.totalCents,
      igvCents: totals.igvCents,
      rule: input.withholding,
    });
    const netPendingCents = totals.totalCents - withholdingCents;
    invoice.props = {
      ...invoice.props,
      shipmentId: input.shipmentId,
      payment:
        input.termsDays === 0
          ? { ...CASH_PAYMENT, withholdingCents }
          : {
              form: 'credito',
              netPendingCents,
              withholdingCents,
              installments: [
                {
                  number: 1,
                  dueDate: plusDays(input.issueDate, input.termsDays),
                  amountCents: netPendingCents,
                },
              ],
            },
    };
    return ok(invoice);
  }

  get id(): string {
    return this.props.id;
  }
  get docType(): BillingDocType {
    return this.props.docType;
  }
  get status(): InvoiceStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get reference(): InvoiceReference | null {
    return this.props.reference;
  }
  get noteReasonCode(): CreditNoteReasonCode | null {
    return this.props.noteReasonCode;
  }
  get sunatDocCode(): string {
    return SUNAT_DOC_CODES[this.props.docType];
  }
  /** Serie y correlativo como se imprimen (`B001-00000123`). */
  get fullNumber(): string {
    return `${this.props.series}-${String(this.props.number).padStart(8, '0')}`;
  }
  /** Le falta la respuesta del PSE (por enviar o esperando a SUNAT). */
  get isPending(): boolean {
    return this.props.status === 'queued' || this.props.status === 'sent';
  }
  /** Ya es válido ante SUNAT (aceptado, con o sin observaciones). */
  get isValid(): boolean {
    return this.props.status === 'accepted' || this.props.status === 'observed';
  }

  snapshot(): InvoiceProps {
    return this.props;
  }

  pullStatusEvents(): InvoiceStatusEvent[] {
    const events = this.statusEvents;
    this.statusEvents = [];
    return events;
  }

  /**
   * Nota de crédito por el total de este comprobante (anulación o devolución total, doc 15 §5.4):
   * mismas líneas y montos, nunca más que el original. No se emite sobre un comprobante
   * rechazado (no existe para SUNAT) ni ya anulado.
   */
  creditNote(input: {
    readonly id: string;
    readonly numbering: Numbering;
    readonly reasonCode: CreditNoteReasonCode;
    readonly reason: string;
    readonly issueDate: IsoDate;
    readonly now: Date;
  }): Result<Invoice, DomainError> {
    const original = this.props;
    if (original.docType !== 'boleta' && original.docType !== 'factura') {
      return err(
        DomainError.businessRule(
          'billing.not_creditable',
          'Solo se emiten notas de crédito sobre boletas y facturas',
        ),
      );
    }
    if (original.status === 'rejected' || original.status === 'voided') {
      return err(
        DomainError.businessRule(
          'billing.not_creditable',
          `El comprobante ${this.fullNumber} está ${original.status === 'rejected' ? 'rechazado' : 'anulado'}`,
        ),
      );
    }
    const reason = input.reason.trim().slice(0, 250) || CREDIT_NOTE_REASONS[input.reasonCode];
    const note = new Invoice({
      ...original,
      id: input.id,
      docType: 'nota_credito',
      series: input.numbering.series,
      number: input.numbering.number,
      issueDate: input.issueDate,
      issuedAt: input.now,
      reference: {
        invoiceId: original.id,
        docType: original.docType,
        series: original.series,
        number: original.number,
        issueDate: original.issueDate,
      },
      noteReasonCode: input.reasonCode,
      noteReason: reason,
      externalReference: null,
      shipmentId: null,
      payment: CASH_PAYMENT,
      status: 'queued',
      pse: EMPTY_PSE,
      retryCount: 0,
      lastError: null,
      nextAttemptAt: input.now,
      sentAt: null,
      acceptedAt: null,
      version: 0,
    });
    note.statusEvents.push({ status: 'queued', code: null, message: null, occurredAt: input.now });
    return ok(note);
  }

  /**
   * Nota de crédito parcial por devolución (motivo 07, doc 15 §5.4): una línea por lo devuelto de
   * cada línea del comprobante, con el total e IGV que reembolsó la tienda (precio efectivo
   * prorrateado), y el envío si se devolvió. Ninguna línea supera a la original; el acumulado de
   * notas lo controla la BD.
   */
  partialCreditNote(input: {
    readonly id: string;
    readonly numbering: Numbering;
    readonly reason: string;
    readonly externalReference: string;
    readonly items: readonly {
      readonly salesOrderLineId: string;
      readonly quantity: number;
      readonly totalCents: number;
      readonly taxCents: number;
    }[];
    readonly shipping: { readonly totalCents: number; readonly taxCents: number } | null;
    readonly igvRateBasisPoints: number;
    readonly issueDate: IsoDate;
    readonly now: Date;
  }): Result<Invoice, DomainError> {
    const base = this.creditNote({
      id: input.id,
      numbering: input.numbering,
      reasonCode: '07',
      reason: input.reason,
      issueDate: input.issueDate,
      now: input.now,
    });
    if (!base.ok) return base;
    const original = this.props;
    const lines: InvoiceLine[] = [];
    const invalidLine = (message: string, details?: Record<string, unknown>) =>
      err(DomainError.validation('billing.invalid_credit_line', message, details));
    for (const item of input.items) {
      const line = original.lines.find(
        (candidate) => candidate.salesOrderLineId === item.salesOrderLineId && !candidate.isFree,
      );
      if (line === undefined) {
        return invalidLine(`La línea devuelta no está en ${this.fullNumber}`, {
          salesOrderLineId: item.salesOrderLineId,
        });
      }
      // Una unidad que se regaló o se cobró en cero no tiene nada que acreditar.
      if (item.totalCents === 0 && item.taxCents === 0) continue;
      if (
        !Number.isInteger(item.quantity) ||
        item.quantity <= 0 ||
        item.quantity > line.quantity ||
        item.taxCents < 0 ||
        item.totalCents < item.taxCents ||
        item.totalCents > line.totalCents ||
        item.taxCents > line.igvCents
      ) {
        return invalidLine(`Lo devuelto de ${line.sku ?? line.description} supera lo facturado`, {
          sku: line.sku,
        });
      }
      lines.push(
        chargedLine(
          lines.length + 1,
          sourceOf(line),
          {
            quantity: item.quantity,
            unitPriceCents: Math.round(line.unitPriceMicros / MICROS_PER_CENT),
            totalCents: item.totalCents,
            taxCents: item.taxCents,
            taxCategory: taxCategoryOf(line.igvAffectationCode),
          },
          input.igvRateBasisPoints,
        ),
      );
    }
    if (input.shipping !== null) {
      const line = original.lines.find((candidate) => candidate.uomCode === 'ZZ');
      if (
        line === undefined ||
        input.shipping.totalCents <= 0 ||
        input.shipping.taxCents < 0 ||
        input.shipping.totalCents > line.totalCents ||
        input.shipping.taxCents > line.igvCents
      ) {
        return invalidLine(`El envío devuelto no calza con el de ${this.fullNumber}`);
      }
      lines.push(
        chargedLine(
          lines.length + 1,
          sourceOf(line),
          {
            quantity: 1,
            unitPriceCents: input.shipping.totalCents,
            totalCents: input.shipping.totalCents,
            taxCents: input.shipping.taxCents,
            taxCategory: 'gravado',
          },
          input.igvRateBasisPoints,
        ),
      );
    }
    const totals = totalsOf(lines);
    if (lines.length === 0 || totals.totalCents <= 0) {
      return invalidLine('La nota de crédito no tiene nada que devolver');
    }
    const note = base.value;
    note.props = { ...note.props, lines, totals, externalReference: input.externalReference };
    return ok(note);
  }

  /**
   * Lo que queda por acreditar de cada línea cobrada (los regalos no tienen valor), descontando las
   * notas de crédito ya emitidas sobre este comprobante (las vigentes: sin las rechazadas).
   */
  creditable(notes: readonly Invoice[]): CreditableLine[] {
    const keyOf = (line: InvoiceLine) => (line.uomCode === 'ZZ' ? 'shipping' : line.salesOrderLineId);
    const credited = new Map<string | null, { total: number; tax: number }>();
    for (const note of notes) {
      const props = note.snapshot();
      if (props.reference?.invoiceId !== this.props.id || props.status === 'rejected') continue;
      for (const line of props.lines) {
        const sum = credited.get(keyOf(line)) ?? { total: 0, tax: 0 };
        credited.set(keyOf(line), { total: sum.total + line.totalCents, tax: sum.tax + line.igvCents });
      }
    }
    return this.props.lines
      .filter((line) => !line.isFree)
      .map((line) => {
        const used = credited.get(keyOf(line)) ?? { total: 0, tax: 0 };
        return {
          line,
          totalCents: Math.max(0, line.totalCents - used.total),
          taxCents: Math.max(0, line.igvCents - used.tax),
        };
      });
  }

  /**
   * Nota de crédito por un **monto** sin devolución de productos (motivo `AMOUNT_CREDIT_REASON`):
   * se reparte por resto mayor entre lo que queda por acreditar de cada línea, y el IGV de cada
   * parte sale de la proporción de esa línea (si se acredita todo lo que queda, exacto). Así el
   * gravado, el exonerado y el inafecto bajan en su proporción. Nunca más de lo que queda.
   */
  amountCreditNote(input: {
    readonly id: string;
    readonly numbering: Numbering;
    readonly reason: string;
    readonly externalReference: string;
    readonly amountCents: number;
    /** Notas ya emitidas sobre este comprobante. */
    readonly priorNotes: readonly Invoice[];
    readonly igvRateBasisPoints: number;
    readonly issueDate: IsoDate;
    readonly now: Date;
  }): Result<Invoice, DomainError> {
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
      return err(
        DomainError.validation('billing.invalid_credit_amount', 'El monto a acreditar debe ser positivo'),
      );
    }
    const base = this.creditNote({
      id: input.id,
      numbering: input.numbering,
      reasonCode: AMOUNT_CREDIT_REASON,
      reason: input.reason,
      issueDate: input.issueDate,
      now: input.now,
    });
    if (!base.ok) return base;
    const creditable = this.creditable(input.priorNotes).filter((c) => c.totalCents > 0);
    const remainingCents = creditable.reduce((sum, c) => sum + c.totalCents, 0);
    if (input.amountCents > remainingCents) {
      return err(
        DomainError.businessRule(
          'billing.credit_exceeds_invoice',
          `El monto supera lo que queda por acreditar de ${this.fullNumber}`,
          { amountCents: input.amountCents, remainingCents },
        ),
      );
    }
    const shares = allocateByWeight(
      input.amountCents,
      creditable.map((c) => c.totalCents),
    );
    const lines: InvoiceLine[] = [];
    creditable.forEach((c, i) => {
      const share = shares[i]!;
      if (share === 0) return;
      const taxCents =
        share === c.totalCents
          ? c.taxCents
          : Math.min(c.taxCents, roundHalfUpDiv(share * c.taxCents, c.totalCents));
      lines.push(
        chargedLine(
          lines.length + 1,
          sourceOf(c.line),
          {
            quantity: 1,
            unitPriceCents: share,
            totalCents: share,
            taxCents,
            taxCategory: taxCategoryOf(c.line.igvAffectationCode),
          },
          input.igvRateBasisPoints,
        ),
      );
    });
    const note = base.value;
    note.props = {
      ...note.props,
      lines,
      totals: totalsOf(lines),
      externalReference: input.externalReference,
    };
    return ok(note);
  }

  /** Una nota de crédito espera a que SUNAT acepte el comprobante que modifica. */
  canBeSubmitted(referenceStatus: InvoiceStatus | null): boolean {
    if (!this.isPending) return false;
    if (this.props.reference === null) return true;
    return referenceStatus === 'accepted' || referenceStatus === 'observed';
  }

  /** Registra la respuesta del PSE (o la falla al hablar con él). */
  recordOutcome(outcome: SubmissionOutcome, now: Date): void {
    if (!this.isPending) return;
    const before = this.props.status;
    switch (outcome.kind) {
      case 'accepted':
      case 'observed': {
        const { ack } = outcome;
        this.props = {
          ...this.props,
          status: outcome.kind,
          pse: {
            provider: ack.provider,
            externalId: ack.externalId,
            responseCode: ack.code,
            responseMessage: ack.message,
            hashCode: ack.hashCode,
            qrText: ack.qrText,
            pdfUrl: ack.pdfUrl,
            xmlUrl: ack.xmlUrl,
            cdrUrl: ack.cdrUrl,
          },
          sentAt: this.props.sentAt ?? now,
          acceptedAt: now,
          lastError: null,
          nextAttemptAt: null,
        };
        this.recordStatus(ack.code, ack.message, now);
        return;
      }
      case 'pending':
        this.props = {
          ...this.props,
          status: 'sent',
          pse: { ...this.props.pse, provider: outcome.provider, externalId: outcome.externalId },
          sentAt: this.props.sentAt ?? now,
          lastError: null,
          retryCount: 0,
          // Consulta de nuevo tras un lapso que crece con la espera (30 s … 1 h).
          nextAttemptAt: new Date(
            now.getTime() +
              Math.min(
                Math.max(FIRST_RETRY_MS, now.getTime() - (this.props.sentAt ?? now).getTime()),
                MAX_RETRY_MS,
              ),
          ),
        };
        if (before !== 'sent') this.recordStatus(null, null, now);
        return;
      case 'rejected':
        this.props = {
          ...this.props,
          status: 'rejected',
          pse: {
            ...this.props.pse,
            provider: outcome.provider,
            externalId: outcome.externalId ?? this.props.pse.externalId,
            responseCode: outcome.code,
            responseMessage: outcome.message,
          },
          lastError: outcome.message,
          nextAttemptAt: null,
        };
        this.recordStatus(outcome.code, outcome.message, now);
        return;
      case 'failed': {
        const retryCount = this.props.retryCount + 1;
        this.props = {
          ...this.props,
          retryCount,
          lastError: outcome.message.slice(0, 1000),
          nextAttemptAt:
            retryCount >= MAX_SUBMISSION_ATTEMPTS
              ? null
              : new Date(now.getTime() + Math.min(FIRST_RETRY_MS * 2 ** (retryCount - 1), MAX_RETRY_MS)),
        };
        return;
      }
    }
  }

  /** Reintento manual (agotados los automáticos o para no esperar el siguiente). */
  retryNow(now: Date): Result<void, DomainError> {
    if (!this.isPending) {
      return err(
        DomainError.businessRule(
          'billing.not_pending',
          `El comprobante ${this.fullNumber} ya tiene respuesta de SUNAT (${this.props.status})`,
        ),
      );
    }
    this.props = { ...this.props, retryCount: 0, nextAttemptAt: now };
    return ok(undefined);
  }

  /** La nota de crédito que lo anula fue aceptada. */
  markVoided(now: Date, byNote: string): void {
    if (!this.isValid) return;
    this.props = { ...this.props, status: 'voided' };
    this.recordStatus(null, `Anulado con la nota de crédito ${byNote}`, now);
  }

  private recordStatus(code: string | null, message: string | null, now: Date): void {
    this.statusEvents.push({ status: this.props.status, code, message, occurredAt: now });
  }
}

// ─── Reglas de armado ──────────────────────────────────────────────────────

function checkCustomer(
  kind: 'boleta' | 'factura',
  customer: InvoiceCustomer,
): Result<InvoiceCustomer, DomainError> {
  const name = customer.name.trim();
  const documentNumber = customer.documentNumber.trim();
  if (name === '' || documentNumber === '') {
    return err(
      DomainError.validation('billing.invalid_customer', 'Faltan el nombre o el documento del cliente'),
    );
  }
  const address = customer.address?.trim() || null;
  if (kind === 'factura' && (customer.documentType !== 'ruc' || address === null)) {
    return err(
      DomainError.validation(
        'billing.invalid_customer',
        'La factura exige el RUC y la dirección fiscal del cliente',
      ),
    );
  }
  return ok({ ...customer, name, documentNumber, address });
}

/**
 * Líneas del comprobante desde el pedido (doc 10 §1): el IGV de cada línea es el que calculó la
 * tienda (el que vio el cliente), los descuentos van por ítem y sobre el valor sin IGV, los
 * regalos como entregas gratuitas a valor referencial y el envío, si se cobró, como servicio.
 */
export function buildLines(
  order: BillableOrder,
  igvRateBasisPoints: number,
): Result<{ lines: InvoiceLine[]; totals: InvoiceTotals }, DomainError> {
  if (order.lines.length === 0) {
    return err(DomainError.validation('billing.empty', 'El comprobante no tiene líneas'));
  }
  const lines: InvoiceLine[] = [];
  let linesTax = 0;
  for (const line of order.lines) {
    if (
      !Number.isInteger(line.quantity) ||
      line.quantity <= 0 ||
      line.taxCents < 0 ||
      line.totalCents < line.taxCents
    ) {
      return err(
        DomainError.validation('billing.invalid_line', `Línea inválida para facturar: ${line.sku}`, {
          sku: line.sku,
        }),
      );
    }
    linesTax += line.taxCents;
    const source = {
      salesOrderLineId: line.salesOrderLineId,
      variantId: line.variantId,
      sku: line.sku,
      description: line.description,
      uomCode: 'NIU' as const,
    };
    lines.push(
      line.isGift && line.totalCents === 0
        ? freeLine(lines.length + 1, source, line, igvRateBasisPoints)
        : chargedLine(lines.length + 1, source, line, igvRateBasisPoints),
    );
  }
  const shipping = order.shipping ?? { methodName: '', priceCents: 0, discountCents: 0 };
  const shippingNet = shipping.priceCents - shipping.discountCents;
  if (shippingNet > 0) {
    const shippingTax = order.taxCents - linesTax;
    if (shippingTax < 0 || shippingTax > shippingNet) {
      return err(
        DomainError.validation('billing.invalid_line', 'El IGV del pedido no cuadra con el de sus líneas'),
      );
    }
    lines.push(
      chargedLine(
        lines.length + 1,
        {
          salesOrderLineId: null,
          variantId: null,
          sku: null,
          description: `Servicio de envío: ${shipping.methodName}`.slice(0, 500),
          uomCode: 'ZZ',
        },
        {
          quantity: 1,
          unitPriceCents: shipping.priceCents,
          totalCents: shippingNet,
          taxCents: shippingTax,
          taxCategory: 'gravado',
        },
        igvRateBasisPoints,
      ),
    );
  }
  return ok({ lines, totals: totalsOf(lines) });
}

interface LineSource {
  readonly salesOrderLineId: string | null;
  readonly variantId: string | null;
  readonly sku: string | null;
  readonly description: string;
  readonly uomCode: 'NIU' | 'ZZ';
}

interface ChargedAmounts {
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly totalCents: number;
  readonly taxCents: number;
  readonly taxCategory: TaxCategory;
}

function chargedLine(
  lineNumber: number,
  source: LineSource,
  amounts: ChargedAmounts,
  rateBasisPoints: number,
): InvoiceLine {
  const taxed = amounts.taxCategory === 'gravado';
  const igvCents = taxed ? amounts.taxCents : 0;
  const taxableBaseCents = amounts.totalCents - igvCents;
  const grossValueCents = withoutTax(amounts.quantity * amounts.unitPriceCents, taxed, rateBasisPoints);
  return {
    lineNumber,
    ...source,
    quantity: amounts.quantity,
    unitValueMicros: withoutTax(amounts.unitPriceCents * MICROS_PER_CENT, taxed, rateBasisPoints),
    unitPriceMicros: amounts.unitPriceCents * MICROS_PER_CENT,
    discountCents: Math.max(0, grossValueCents - taxableBaseCents),
    taxableBaseCents,
    igvCents,
    totalCents: amounts.totalCents,
    igvAffectationCode: AFFECTATION_CODES[amounts.taxCategory].sale,
    isFree: false,
    referenceUnitValueMicros: null,
  };
}

function freeLine(
  lineNumber: number,
  source: LineSource,
  line: BillableOrderLine,
  rateBasisPoints: number,
): InvoiceLine {
  const referencePriceCents = line.referenceUnitPriceCents ?? line.unitPriceCents;
  return {
    lineNumber,
    ...source,
    quantity: line.quantity,
    unitValueMicros: 0,
    unitPriceMicros: 0,
    discountCents: 0,
    taxableBaseCents: 0,
    igvCents: 0,
    totalCents: 0,
    igvAffectationCode: AFFECTATION_CODES[line.taxCategory].free,
    isFree: true,
    referenceUnitValueMicros: withoutTax(
      referencePriceCents * MICROS_PER_CENT,
      line.taxCategory === 'gravado',
      rateBasisPoints,
    ),
  };
}

function sourceOf(line: InvoiceLine): LineSource {
  return {
    salesOrderLineId: line.salesOrderLineId,
    variantId: line.variantId,
    sku: line.sku,
    description: line.description,
    uomCode: line.uomCode,
  };
}

/** Categoría tributaria de una línea por su código de afectación (catálogo 07). */
function taxCategoryOf(affectationCode: string): TaxCategory {
  if (affectationCode.startsWith('2')) return 'exonerado';
  if (affectationCode.startsWith('3')) return 'inafecto';
  return 'gravado';
}

function withoutTax(amount: number, taxed: boolean, rateBasisPoints: number): number {
  return taxed ? roundHalfUpDiv(amount * 10_000, 10_000 + rateBasisPoints) : amount;
}

function totalsOf(lines: readonly InvoiceLine[]): InvoiceTotals {
  const sum = (
    pick: (line: InvoiceLine) => number,
    filter: (line: InvoiceLine) => boolean = () => true,
  ): number => lines.filter(filter).reduce((total, line) => total + pick(line), 0);
  return {
    taxableBaseCents: sum(
      (l) => l.taxableBaseCents,
      (l) => l.igvAffectationCode === '10',
    ),
    exemptCents: sum(
      (l) => l.taxableBaseCents,
      (l) => l.igvAffectationCode === '20',
    ),
    unaffectedCents: sum(
      (l) => l.taxableBaseCents,
      (l) => l.igvAffectationCode === '30',
    ),
    freeCents: sum(
      (l) => roundHalfUpDiv(l.quantity * (l.referenceUnitValueMicros ?? 0), MICROS_PER_CENT),
      (l) => l.isFree,
    ),
    igvCents: sum((l) => l.igvCents),
    totalDiscountCents: sum((l) => l.discountCents),
    totalCents: sum((l) => l.totalCents),
  };
}

/**
 * Reparte `amount` en proporción a `weights` por resto mayor (empate: el primero), sin perder ni
 * inventar céntimos. Los pesos son positivos y suman al menos `amount`.
 */
export function allocateByWeight(amount: number, weights: readonly number[]): number[] {
  // En enteros grandes: monto × peso puede pasar de 2^53 con comprobantes de millones de soles.
  const total = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (total === 0n) return weights.map(() => 0);
  const parts = weights.map((weight, index) => {
    const product = BigInt(amount) * BigInt(weight);
    return { index, share: product / total, rest: product % total };
  });
  let left = BigInt(amount) - parts.reduce((sum, part) => sum + part.share, 0n);
  const byRest = [...parts].sort((a, b) =>
    a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1,
  );
  for (const part of byRest) {
    if (left === 0n) break;
    part.share += 1n;
    left -= 1n;
  }
  return parts.map((part) => Number(part.share));
}

/** Serie de la nota de crédito: misma letra que el comprobante que modifica (doc 10 §2). */
export function creditNoteSeriesPrefix(series: string): string {
  return series.charAt(0);
}

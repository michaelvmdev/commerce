import { Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IntegrationEvent, type RefundCompletedV1 } from '@commerce/contracts';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';
import { limaDate } from '@commerce/peru';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type BillableOrder,
  creditNoteSeriesPrefix,
  Invoice,
  type InvoiceStatus,
  type SubmissionOutcome,
} from '../domain/invoice';
import {
  BILLABLE_ORDERS,
  type BillableOrders,
  type BillingMessage,
  ELECTRONIC_INVOICING,
  type ElectronicInvoicing,
  INVOICE_REPOSITORY,
  type InvoiceChange,
  type InvoiceRepository,
  type Issuer,
  ISSUER_DIRECTORY,
  type IssuerDirectory,
  SUBMISSION_TRIGGER,
  type SubmissionTrigger,
  TAX_RATES,
  type TaxRates,
} from './ports';

/** Línea acreditada en una nota parcial: lo devuelto con su monto e IGV. */
export interface CreditedLine {
  readonly salesOrderLineId: string;
  readonly quantity: number;
  readonly totalCents: number;
  readonly taxCents: number;
}

// ─── Eventos del e-commerce ─────────────────────────────────────────────────

/**
 * `OrderPaid` emite la boleta o factura del pedido de venta (doc 15 §5.1: al confirmarse el
 * pago); `OrderCancelled` de un pedido cobrado la anula con una nota de crédito por el total
 * (motivo 01). Corre **después** de ventas (necesita el pedido de venta) e inventario. Ambos son
 * idempotentes: un comprobante por pedido y una anulación por comprobante.
 */
@Injectable()
export class BillingOrderEvents implements EcommerceEventHandler {
  readonly eventTypes = ['OrderPaid', 'OrderCancelled', 'RefundCompleted'] as const;

  constructor(
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(BILLABLE_ORDERS) private readonly orders: BillableOrders,
    @Inject(TAX_RATES) private readonly rates: TaxRates,
    @Inject(SUBMISSION_TRIGGER) private readonly submission: SubmissionTrigger,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType === 'OrderPaid') return this.invoiceOrder(event.payload.orderId);
    if (event.eventType === 'OrderCancelled') {
      const { wasPaid, orderId, orderNumber, reason } = event.payload;
      return wasPaid ? this.annul(orderId, orderNumber, reason) : ok('stale');
    }
    if (event.eventType === 'RefundCompleted') return this.creditRefund(event.payload);
    return err(DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`));
  }

  private async invoiceOrder(orderId: string): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const order = await this.orders.forEcommerceOrder(orderId);
    if (order === null) {
      return err(
        DomainError.conflict('billing.order_not_found', 'El pedido de venta aún no existe', { orderId }),
      );
    }
    return this.issueFor(order);
  }

  /** Boleta o factura de un pedido de venta cobrado (también los de marketplace). */
  async issueFor(order: BillableOrder): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if ((await this.invoices.findForSalesOrder(order.salesOrderId)) !== null) return ok('duplicate');
    const now = this.clock.now();
    const issueDate = limaDate(now);
    const rate = await this.rates.igvRateBasisPoints(issueDate);
    if (rate === null) {
      return err(
        DomainError.conflict('billing.igv_rate_missing', `No hay una tasa de IGV vigente el ${issueDate}`),
      );
    }
    const issued = await this.invoices.issue(
      { docType: order.invoiceKind, channel: order.channel, prefix: null },
      (numbering) =>
        Invoice.issueForOrder({
          id: this.ids.next(),
          numbering,
          order,
          igvRateBasisPoints: rate,
          issueDate,
          now,
        }),
    );
    return this.outcome(issued);
  }

  /**
   * Anulación del pedido pagado: nota de crédito **total** (motivo 01) si el comprobante no tiene
   * otras notas. Si ya tiene (un reembolso manual parcial antes de cancelar), la anulación no
   * puede ser por el total: se acredita lo que queda con una nota por monto, una sola vez.
   */
  private async annul(
    orderId: string,
    orderNumber: number,
    reason: string,
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const order = await this.orders.forEcommerceOrder(orderId);
    if (order === null) return ok('stale');
    return this.annulFor(order, `WEB-${orderNumber}`, reason, `cancel:${orderId}`);
  }

  /**
   * Anula el comprobante de un pedido de venta (también los de marketplace); `stale` si no tiene.
   * `remainderReference` hace idempotente la nota por el saldo.
   */
  async annulFor(
    order: BillableOrder,
    orderLabel: string,
    reason: string,
    remainderReference: string,
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const original = await this.invoices.findForSalesOrder(order.salesOrderId);
    if (original === null) return ok('stale');
    if ((await this.invoices.findAnnulmentOf(original.id)) !== null) return ok('duplicate');
    if ((await this.invoices.findByExternalReference(remainderReference)) !== null) return ok('duplicate');
    const now = this.clock.now();
    const prefix = creditNoteSeriesPrefix(original.snapshot().series);
    const priorNotes = await this.invoices.creditNotesOf(original.id);
    if (priorNotes.length > 0) {
      const remaining = original.creditable(priorNotes).reduce((sum, line) => sum + line.totalCents, 0);
      if (remaining === 0) return ok('stale');
      return this.creditAmount(order, original, {
        amountCents: remaining,
        reason: `Anulación del pedido ${orderLabel}: ${reason}`.slice(0, 250),
        externalReference: remainderReference,
        priorNotes,
      });
    }
    const issued = await this.invoices.issue(
      { docType: 'nota_credito', channel: order.channel, prefix },
      (numbering) =>
        original.creditNote({
          id: this.ids.next(),
          numbering,
          reasonCode: '01',
          reason,
          issueDate: limaDate(now),
          now,
        }),
    );
    return this.outcome(issued);
  }

  /**
   * Nota de crédito por un monto sin devolución de productos (reembolso manual o saldo de una
   * anulación), repartida entre lo que queda por acreditar de cada línea. Idempotente por la
   * referencia externa (el id del reembolso o `cancel:<pedido>`).
   */
  private async creditAmount(
    order: BillableOrder,
    original: Invoice,
    input: {
      readonly amountCents: number;
      readonly reason: string;
      readonly externalReference: string;
      readonly priorNotes: readonly Invoice[];
    },
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const now = this.clock.now();
    const issueDate = limaDate(now);
    const rate = await this.rates.igvRateBasisPoints(issueDate);
    if (rate === null) {
      return err(
        DomainError.conflict('billing.igv_rate_missing', `No hay una tasa de IGV vigente el ${issueDate}`),
      );
    }
    const issued = await this.invoices.issue(
      {
        docType: 'nota_credito',
        channel: order.channel,
        prefix: creditNoteSeriesPrefix(original.snapshot().series),
      },
      (numbering) =>
        original.amountCreditNote({
          id: this.ids.next(),
          numbering,
          reason: input.reason,
          externalReference: input.externalReference,
          amountCents: input.amountCents,
          priorNotes: input.priorNotes,
          igvRateBasisPoints: rate,
          issueDate,
          now,
        }),
    );
    return this.outcome(issued);
  }

  /** Reembolso manual sin devolución ni cancelación: nota de crédito por el monto reembolsado. */
  private async creditManualRefund(
    refund: RefundCompletedV1['payload'],
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    // El que cancela el pedido lo cubre la anulación (`OrderCancelled`).
    if (refund.cancelsOrder) return ok('stale');
    if ((await this.invoices.findByExternalReference(refund.refundId)) !== null) return ok('duplicate');
    const order = await this.orders.forEcommerceOrder(refund.orderId);
    const original = order === null ? null : await this.invoices.findForSalesOrder(order.salesOrderId);
    if (order === null || original === null) {
      return err(
        DomainError.conflict('billing.invoice_not_found', 'El pedido aún no tiene comprobante', {
          orderId: refund.orderId,
        }),
      );
    }
    if ((await this.invoices.findAnnulmentOf(original.id)) !== null) return ok('stale');
    return this.creditAmount(order, original, {
      amountCents: refund.amountCents,
      reason: `Reembolso del pedido WEB-${refund.orderNumber}`,
      externalReference: refund.refundId,
      priorNotes: await this.invoices.creditNotesOf(original.id),
    });
  }

  /**
   * Nota de crédito parcial (motivo 07) por el reembolso de una devolución: lo devuelto por línea
   * con los montos que reembolsó la tienda, y el envío si se devolvió. Idempotente por reembolso.
   */
  private async creditRefund(
    refund: RefundCompletedV1['payload'],
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (refund.returnId === null) return this.creditManualRefund(refund);
    if ((await this.invoices.findByExternalReference(refund.refundId)) !== null) return ok('duplicate');
    const order = await this.orders.forEcommerceOrder(refund.orderId);
    const original = order === null ? null : await this.invoices.findForSalesOrder(order.salesOrderId);
    if (order === null || original === null) {
      // Llegó antes que el pedido o su comprobante: el e-commerce reintenta.
      return err(
        DomainError.conflict('billing.invoice_not_found', 'El pedido aún no tiene comprobante', {
          orderId: refund.orderId,
        }),
      );
    }
    const items: CreditedLine[] = [];
    for (const item of refund.items) {
      const line = order.lines.find((candidate) => candidate.externalLineId === item.orderLineId);
      if (line === undefined) {
        return err(
          DomainError.validation('billing.invalid_credit_line', 'La línea devuelta no está en el pedido', {
            orderLineId: item.orderLineId,
          }),
        );
      }
      items.push({
        salesOrderLineId: line.salesOrderLineId,
        quantity: item.quantity,
        totalCents: item.totalCents,
        taxCents: item.taxCents,
      });
    }
    return this.creditLines(order, original, {
      reason: `Devolución de productos del pedido WEB-${refund.orderNumber}`,
      externalReference: refund.refundId,
      items,
      shipping: refund.shipping !== null && refund.shipping.totalCents > 0 ? refund.shipping : null,
    });
  }

  /**
   * Nota de crédito parcial (motivo 07) por líneas devueltas de un pedido de venta de otro canal
   * (devolución en caja, doc 19 §4). Idempotente por la referencia externa; `stale` si el
   * comprobante ya se anuló.
   */
  async creditLinesFor(
    order: BillableOrder,
    input: {
      readonly reason: string;
      readonly externalReference: string;
      readonly items: readonly CreditedLine[];
    },
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if ((await this.invoices.findByExternalReference(input.externalReference)) !== null)
      return ok('duplicate');
    const original = await this.invoices.findForSalesOrder(order.salesOrderId);
    if (original === null) {
      return err(
        DomainError.conflict('billing.invoice_not_found', 'El pedido aún no tiene comprobante', {
          salesOrderId: order.salesOrderId,
        }),
      );
    }
    if ((await this.invoices.findAnnulmentOf(original.id)) !== null) return ok('stale');
    return this.creditLines(order, original, { ...input, shipping: null });
  }

  private async creditLines(
    order: BillableOrder,
    original: Invoice,
    input: {
      readonly reason: string;
      readonly externalReference: string;
      readonly items: readonly CreditedLine[];
      readonly shipping: { readonly totalCents: number; readonly taxCents: number } | null;
    },
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const now = this.clock.now();
    const issueDate = limaDate(now);
    const rate = await this.rates.igvRateBasisPoints(issueDate);
    if (rate === null) {
      return err(
        DomainError.conflict('billing.igv_rate_missing', `No hay una tasa de IGV vigente el ${issueDate}`),
      );
    }
    const issued = await this.invoices.issue(
      {
        docType: 'nota_credito',
        channel: order.channel,
        prefix: creditNoteSeriesPrefix(original.snapshot().series),
      },
      (numbering) =>
        original.partialCreditNote({
          id: this.ids.next(),
          numbering,
          reason: input.reason,
          externalReference: input.externalReference,
          items: input.items,
          shipping: input.shipping,
          igvRateBasisPoints: rate,
          issueDate,
          now,
        }),
    );
    return this.outcome(issued);
  }

  private outcome(issued: Result<Invoice | null, DomainError>): Result<EcommerceEventOutcome, DomainError> {
    if (!issued.ok) return issued;
    if (issued.value === null) return ok('duplicate');
    this.submission.trigger();
    return ok('applied');
  }
}

// ─── Envío al PSE ──────────────────────────────────────────────────────────

export interface SubmissionReport {
  /** Comprobantes tomados en esta pasada. */
  readonly claimed: number;
  readonly accepted: number;
  readonly observed: number;
  readonly pending: number;
  readonly rejected: number;
  readonly failed: number;
  /** Notas de crédito esperando a que SUNAT acepte el comprobante que modifican. */
  readonly waiting: number;
}

const BATCH_SIZE = 20;
const LEASE_MS = 120_000;

/**
 * Envía al PSE los comprobantes en cola y consulta los ya recibidos (doc 10 §2: el sistema guarda
 * el estado y reintenta). Al quedar válido un comprobante del e-commerce publica `InvoiceIssued`;
 * si es la nota que anula otro, el original pasa a `voided` en la misma transacción.
 */
@Injectable()
export class InvoiceSubmitter {
  private readonly logger = new Logger(InvoiceSubmitter.name);

  constructor(
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(ELECTRONIC_INVOICING) private readonly pse: ElectronicInvoicing,
    @Inject(ISSUER_DIRECTORY) private readonly issuers: IssuerDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async runOnce(): Promise<SubmissionReport> {
    const now = this.clock.now();
    const claimed = await this.invoices.claimDue(now, BATCH_SIZE, new Date(now.getTime() + LEASE_MS));
    const report = {
      claimed: claimed.length,
      accepted: 0,
      observed: 0,
      pending: 0,
      rejected: 0,
      failed: 0,
      waiting: 0,
    };
    if (claimed.length === 0) return report;
    const issuer = await this.issuers.current();
    for (const { invoice, referenceStatus } of claimed) {
      if (!invoice.canBeSubmitted(referenceStatus)) {
        report.waiting++;
        continue;
      }
      const outcome = await this.send(invoice, issuer);
      if (await this.record(invoice, outcome)) report[outcome.kind]++;
    }
    return report;
  }

  private async send(invoice: Invoice, issuer: Issuer | null): Promise<SubmissionOutcome> {
    if (issuer === null) {
      return {
        kind: 'failed',
        message: 'Faltan los datos de la empresa emisora (RUC, razón social y dirección)',
      };
    }
    const document = { issuer, invoice: invoice.snapshot(), sunatDocCode: invoice.sunatDocCode };
    try {
      return invoice.status === 'sent' ? await this.pse.status(document) : await this.pse.submit(document);
    } catch (error) {
      return { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Guarda la respuesta; false si otro proceso tocó el comprobante (lo verá en la siguiente pasada). */
  private async record(invoice: Invoice, outcome: SubmissionOutcome): Promise<boolean> {
    const now = this.clock.now();
    const changes: InvoiceChange[] = [{ invoice, expectedVersion: invoice.version }];
    invoice.recordOutcome(outcome, now);
    const messages: BillingMessage[] = [];
    if (invoice.isValid) {
      const message = invoiceIssuedMessage(invoice, this.ids.next(), now);
      if (message !== null) messages.push(message);
      const reference = invoice.reference;
      if (invoice.noteReasonCode === '01' && reference !== null) {
        const original = await this.invoices.findById(reference.invoiceId);
        if (original !== null) {
          changes.push({ invoice: original, expectedVersion: original.version });
          original.markVoided(now, invoice.fullNumber);
        }
      }
    }
    if (outcome.kind === 'rejected' || outcome.kind === 'failed') {
      this.logger.warn(`Comprobante ${invoice.fullNumber}: ${outcome.kind} — ${outcome.message}`);
    }
    try {
      await this.invoices.save(changes, messages);
      return true;
    } catch (error) {
      if (!(error instanceof ConcurrencyConflictError)) throw error;
      this.logger.warn(`Comprobante ${invoice.fullNumber} cambiado por otro proceso; se reintenta luego`);
      return false;
    }
  }
}

/** `InvoiceIssued@1` para el e-commerce (solo comprobantes de pedidos de ese canal). */
export function invoiceIssuedMessage(invoice: Invoice, eventId: string, now: Date): BillingMessage | null {
  const s = invoice.snapshot();
  if (s.origin.channel !== 'ecommerce' || s.origin.externalOrderId === null) return null;
  if (s.status !== 'accepted' && s.status !== 'observed') return null;
  return {
    eventId,
    eventType: 'InvoiceIssued',
    eventVersion: 1,
    aggregateId: s.id,
    occurredAt: now,
    payload: {
      invoiceId: s.id,
      orderId: s.origin.externalOrderId,
      docType: s.docType,
      series: s.series,
      number: s.number,
      issueDate: s.issueDate,
      issuedAt: s.issuedAt.toISOString(),
      currency: s.currency,
      totalCents: s.totals.totalCents,
      taxCents: s.totals.igvCents,
      sunatStatus: s.status,
      pdfUrl: s.pse.pdfUrl,
      xmlUrl: s.pse.xmlUrl,
      reference:
        s.reference === null
          ? null
          : {
              invoiceId: s.reference.invoiceId,
              docType: s.reference.docType,
              series: s.reference.series,
              number: s.reference.number,
            },
      reason: s.noteReason,
    },
  };
}

/**
 * Dispara el envío tras emitir sin bloquear la respuesta. Si ya hay una pasada en curso en esta
 * instancia, agenda UNA más al terminar. El Cron hace de barrido de seguridad.
 */
export class BackgroundSubmission implements SubmissionTrigger {
  private running = false;
  private again = false;

  constructor(
    private readonly submitter: InvoiceSubmitter,
    private readonly run: (task: Promise<unknown>) => void,
    private readonly onError: (error: unknown) => void,
  ) {}

  trigger(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.run(this.loop());
  }

  private async loop(): Promise<void> {
    try {
      do {
        this.again = false;
        await this.submitter.runOnce();
      } while (this.again);
    } catch (error) {
      this.onError(error);
    } finally {
      this.running = false;
    }
  }
}

// ─── Reintento manual ──────────────────────────────────────────────────────

export class RetryInvoiceSubmissionCommand {
  constructor(readonly invoiceId: string) {}
}

export interface RetryResult {
  readonly status: InvoiceStatus;
  readonly nextAttemptAt: Date | null;
}

/** Pone al frente un comprobante pendiente (agotados los reintentos o para no esperar). */
@CommandHandler(RetryInvoiceSubmissionCommand)
export class RetryInvoiceSubmissionHandler implements ICommandHandler<
  RetryInvoiceSubmissionCommand,
  Result<RetryResult, DomainError>
> {
  constructor(
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(SUBMISSION_TRIGGER) private readonly submission: SubmissionTrigger,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ invoiceId }: RetryInvoiceSubmissionCommand): Promise<Result<RetryResult, DomainError>> {
    const invoice = await this.invoices.findById(invoiceId);
    if (invoice === null) {
      return err(
        DomainError.notFound('billing.invoice_not_found', 'Comprobante no encontrado', { invoiceId }),
      );
    }
    const version = invoice.version;
    const retried = invoice.retryNow(this.clock.now());
    if (!retried.ok) return retried;
    await this.invoices.save([{ invoice, expectedVersion: version }], []);
    this.submission.trigger();
    const s = invoice.snapshot();
    return ok({ status: s.status, nextAttemptAt: s.nextAttemptAt });
  }
}

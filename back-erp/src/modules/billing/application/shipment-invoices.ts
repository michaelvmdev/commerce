import { Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, EventsHandler, type ICommandHandler, type IEventHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { B2bShipmentDispatched } from '../../sales/application/sales-commands';
import { Invoice } from '../domain/invoice';
import {
  BILLABLE_ORDERS,
  type BillableOrders,
  INVOICE_REPOSITORY,
  type InvoiceRepository,
  SUBMISSION_TRIGGER,
  type SubmissionTrigger,
  TAX_RATES,
  type TaxRates,
} from './ports';

export type ShipmentInvoiceOutcome = 'issued' | 'duplicate';

export class IssueShipmentInvoiceCommand {
  constructor(readonly shipmentId: string) {}
}

/**
 * Factura de un despacho de venta directa (doc 15 §5.2 y §5.3): serie `F…` del canal `b2b`, al
 * crédito con el plazo del pedido (monto neto pendiente y cuota) o al contado, y la retención del
 * IGV si el cliente es agente. El adaptador crea en la **misma transacción** la cuenta por cobrar
 * al cliente con las mismas cuotas. Idempotente: una factura vigente por despacho.
 */
@CommandHandler(IssueShipmentInvoiceCommand)
export class IssueShipmentInvoiceHandler implements ICommandHandler<
  IssueShipmentInvoiceCommand,
  Result<ShipmentInvoiceOutcome, DomainError>
> {
  constructor(
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(BILLABLE_ORDERS) private readonly orders: BillableOrders,
    @Inject(TAX_RATES) private readonly rates: TaxRates,
    @Inject(SUBMISSION_TRIGGER) private readonly submission: SubmissionTrigger,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    shipmentId,
  }: IssueShipmentInvoiceCommand): Promise<Result<ShipmentInvoiceOutcome, DomainError>> {
    const billable = await this.orders.forShipment(shipmentId);
    if (billable === null) {
      return err(
        DomainError.notFound('billing.shipment_not_found', 'No hay un despacho de venta directa con ese id', {
          shipmentId,
        }),
      );
    }
    if ((await this.invoices.findForShipment(shipmentId)) !== null) return ok('duplicate');
    const now = this.clock.now();
    const issueDate = limaDate(now);
    const rate = await this.rates.igvRateBasisPoints(issueDate);
    if (rate === null) {
      return err(
        DomainError.conflict('billing.igv_rate_missing', `No hay una tasa de IGV vigente el ${issueDate}`),
      );
    }
    const withholding = billable.isWithholdingAgent ? await this.rates.withholdingRule(issueDate) : null;
    const issued = await this.invoices.issue(
      { docType: 'factura', channel: 'b2b', prefix: null },
      (numbering) =>
        Invoice.issueForShipment({
          id: this.ids.next(),
          numbering,
          order: billable.order,
          shipmentId,
          termsDays: billable.termsDays,
          isWithholdingAgent: billable.isWithholdingAgent,
          withholding,
          igvRateBasisPoints: rate,
          issueDate,
          now,
        }),
    );
    if (!issued.ok) return issued;
    if (issued.value === null) return ok('duplicate');
    this.submission.trigger();
    return ok('issued');
  }
}

/** Factura al despachar; si falla (sin tasa, sin serie), la emite el barrido del Cron de facturación. */
@EventsHandler(B2bShipmentDispatched)
export class B2bShipmentBillingReactor implements IEventHandler<B2bShipmentDispatched> {
  private readonly logger = new Logger(B2bShipmentBillingReactor.name);

  constructor(private readonly handler: IssueShipmentInvoiceHandler) {}

  async handle(event: B2bShipmentDispatched): Promise<void> {
    try {
      const result = await this.handler.execute(new IssueShipmentInvoiceCommand(event.shipmentId));
      if (!result.ok)
        this.logger.warn(`Factura del despacho ${event.shipmentId} pendiente: ${result.error.message}`);
    } catch (error) {
      this.logger.error(error);
    }
  }
}

export interface ShipmentInvoicingReport {
  readonly issued: number;
  readonly failed: number;
}

const SWEEP_LIMIT = 50;

/** Barrido de seguridad: factura los despachos de venta directa que quedaron sin factura vigente. */
@Injectable()
export class PendingShipmentInvoices {
  private readonly logger = new Logger(PendingShipmentInvoices.name);

  constructor(
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    private readonly handler: IssueShipmentInvoiceHandler,
  ) {}

  async runOnce(): Promise<ShipmentInvoicingReport> {
    let issued = 0;
    let failed = 0;
    for (const shipmentId of await this.invoices.shipmentsToInvoice(SWEEP_LIMIT)) {
      const result = await this.handler.execute(new IssueShipmentInvoiceCommand(shipmentId));
      if (result.ok) {
        if (result.value === 'issued') issued += 1;
        continue;
      }
      failed += 1;
      this.logger.warn(`Factura del despacho ${shipmentId}: ${result.error.message}`);
    }
    return { issued, failed };
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import {
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';
import { type IsoDate, rateToBasisPoints } from '@commerce/peru';
import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../../../sales/domain/repositories';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type BillableOrders,
  type BillableShipment,
  type BillingMessage,
  type ClaimedInvoice,
  type InvoiceChange,
  type InvoiceRepository,
  type Issuer,
  type IssuerDirectory,
  type SeriesRequest,
  type TaxRates,
} from '../../application/ports';
import { type SalesOrderProps } from '../../../sales/domain/sales-order';
import {
  type BillableOrder,
  type BillableOrderLine,
  type BillingChannel,
  type BillingDocType,
  type CreditNoteReasonCode,
  type CustomerDocumentType,
  Invoice,
  type InvoiceLine,
  type InvoicePayment,
  type InvoiceStatus,
  type Numbering,
  type WithholdingRule,
} from '../../domain/invoice';

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const MICROS = 1_000_000;

/** Millonésimas de sol → decimal exacto con 6 decimales (texto para Prisma). */
export function microsToDecimal(micros: number): string {
  const sign = micros < 0 ? '-' : '';
  const abs = Math.abs(micros);
  return `${sign}${Math.trunc(abs / MICROS)}.${String(abs % MICROS).padStart(6, '0')}`;
}

const decimalToMicros = (value: Prisma.Decimal): number => Math.round(Number(value.toString()) * MICROS);
const isoDate = (value: Date): IsoDate => value.toISOString().slice(0, 10);
const dateOf = (value: IsoDate): Date => new Date(`${value}T00:00:00.000Z`);

const invoiceInclude = {
  lines: { orderBy: { lineNumber: 'asc' } },
  installments: { orderBy: { installmentNumber: 'asc' } },
  salesOrder: { select: { channel: true, externalReference: true } },
  referenceInvoice: { select: { docType: true, series: true, number: true, issueDate: true, status: true } },
} satisfies Prisma.InvoiceInclude;

type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

function toLine(row: InvoiceRow['lines'][number]): InvoiceLine {
  return {
    lineNumber: row.lineNumber,
    salesOrderLineId: row.salesOrderLineId,
    variantId: row.variantId,
    sku: row.sku,
    description: row.description,
    uomCode: row.uomCode as InvoiceLine['uomCode'],
    quantity: Number(row.quantity.toString()),
    unitValueMicros: decimalToMicros(row.unitValue),
    unitPriceMicros: decimalToMicros(row.unitPrice),
    discountCents: Number(row.discountCents),
    taxableBaseCents: Number(row.taxableBaseCents),
    igvCents: Number(row.igvCents),
    totalCents: Number(row.totalCents),
    igvAffectationCode: row.igvAffectationCode,
    isFree: row.isFree,
    referenceUnitValueMicros:
      row.referenceUnitValue === null ? null : decimalToMicros(row.referenceUnitValue),
  };
}

function toAggregate(row: InvoiceRow): Invoice {
  const reference = row.referenceInvoice;
  return Invoice.fromSnapshot({
    id: row.id,
    docType: row.docType,
    series: row.series,
    number: row.number,
    issueDate: isoDate(row.issueDate),
    issuedAt: row.issuedAt ?? row.createdAt,
    currency: row.currency,
    customer: {
      documentType: row.customerDocType as CustomerDocumentType,
      documentNumber: row.customerDocNumber,
      name: row.customerName,
      address: row.customerAddress,
      email: row.customerEmail,
    },
    origin: {
      salesOrderId: row.salesOrderId,
      channel: (row.salesOrder?.channel ?? null) as BillingChannel | null,
      externalOrderId: row.salesOrder?.externalReference ?? null,
    },
    lines: row.lines.map(toLine),
    totals: {
      taxableBaseCents: Number(row.taxableBaseCents),
      exemptCents: Number(row.exemptCents),
      unaffectedCents: Number(row.unaffectedCents),
      freeCents: Number(row.freeCents),
      igvCents: Number(row.igvCents),
      totalDiscountCents: Number(row.totalDiscountCents),
      totalCents: Number(row.totalCents),
    },
    reference:
      reference === null
        ? null
        : {
            invoiceId: row.referenceInvoiceId as string,
            docType: reference.docType,
            series: reference.series,
            number: reference.number,
            issueDate: isoDate(reference.issueDate),
          },
    noteReasonCode: row.noteReasonCode as CreditNoteReasonCode | null,
    noteReason: row.noteReason,
    externalReference: row.externalReference,
    shipmentId: row.shipmentId,
    payment: paymentOf(row),
    // Los borradores solo existen dentro de la transacción que emite.
    status: row.status as InvoiceStatus,
    pse: {
      provider: row.pseProvider,
      externalId: row.pseExternalId,
      responseCode: row.sunatResponseCode,
      responseMessage: row.sunatResponseMessage,
      hashCode: row.hashCode,
      qrText: row.qrText,
      pdfUrl: row.pdfUrl,
      xmlUrl: row.xmlUrl,
      cdrUrl: row.cdrUrl,
    },
    retryCount: row.retryCount,
    lastError: row.lastError,
    nextAttemptAt: row.nextAttemptAt,
    sentAt: row.sentAt,
    acceptedAt: row.acceptedAt,
    version: row.version,
  });
}

function paymentOf(row: InvoiceRow): InvoicePayment {
  return {
    form: row.paymentForm,
    netPendingCents: row.netPendingCents === null ? null : Number(row.netPendingCents),
    withholdingCents: Number(row.withholdingCents),
    installments: row.installments.map((installment) => ({
      number: installment.installmentNumber,
      dueDate: isoDate(installment.dueDate),
      amountCents: Number(installment.amountCents),
    })),
  };
}

/** Columnas que cambian con la respuesta del PSE (los montos son inmutables). */
function stateData(invoice: Invoice): Prisma.InvoiceUncheckedUpdateManyInput {
  const s = invoice.snapshot();
  return {
    status: s.status,
    pseProvider: s.pse.provider,
    pseExternalId: s.pse.externalId,
    sunatResponseCode: s.pse.responseCode,
    sunatResponseMessage: s.pse.responseMessage,
    hashCode: s.pse.hashCode,
    qrText: s.pse.qrText,
    pdfUrl: s.pse.pdfUrl,
    xmlUrl: s.pse.xmlUrl,
    cdrUrl: s.pse.cdrUrl,
    retryCount: s.retryCount,
    lastError: s.lastError,
    nextAttemptAt: s.nextAttemptAt,
    sentAt: s.sentAt,
    acceptedAt: s.acceptedAt,
  };
}

async function writeStatusEvents(tx: Prisma.TransactionClient, invoice: Invoice): Promise<void> {
  const events = invoice.pullStatusEvents();
  if (events.length === 0) return;
  await tx.invoiceStatusEvent.createMany({
    data: events.map((event) => ({
      invoiceId: invoice.id,
      status: event.status,
      code: event.code,
      message: event.message,
      occurredAt: event.occurredAt,
    })),
  });
}

class Rollback extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

@Injectable()
export class PrismaInvoiceRepository implements InvoiceRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async findById(id: string): Promise<Invoice | null> {
    const row = await this.prisma.invoice.findUnique({ where: { id }, include: invoiceInclude });
    return row === null ? null : toAggregate(row);
  }

  async findForSalesOrder(salesOrderId: string): Promise<Invoice | null> {
    const row = await this.prisma.invoice.findFirst({
      where: {
        salesOrderId,
        shipmentId: null,
        docType: { in: ['boleta', 'factura'] },
        status: { not: 'rejected' },
      },
      include: invoiceInclude,
    });
    return row === null ? null : toAggregate(row);
  }

  async findForShipment(shipmentId: string): Promise<Invoice | null> {
    const row = await this.prisma.invoice.findFirst({
      where: { shipmentId, docType: { in: ['boleta', 'factura'] }, status: { not: 'rejected' } },
      include: invoiceInclude,
    });
    return row === null ? null : toAggregate(row);
  }

  async shipmentsToInvoice(limit: number): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT sh.id FROM shipments sh JOIN sales_orders so ON so.id = sh.sales_order_id
      WHERE so.channel = 'b2b' AND sh.status <> 'cancelled'
        AND NOT EXISTS (SELECT 1 FROM invoices i
                        WHERE i.shipment_id = sh.id AND i.doc_type IN ('boleta', 'factura')
                          AND i.status <> 'rejected')
      ORDER BY sh.dispatched_at, sh.id
      LIMIT ${limit}`;
    return rows.map((row) => row.id);
  }

  async findAnnulmentOf(invoiceId: string): Promise<Invoice | null> {
    const row = await this.prisma.invoice.findFirst({
      where: {
        referenceInvoiceId: invoiceId,
        docType: 'nota_credito',
        noteReasonCode: '01',
        status: { not: 'rejected' },
      },
      include: invoiceInclude,
    });
    return row === null ? null : toAggregate(row);
  }

  async findByExternalReference(externalReference: string): Promise<Invoice | null> {
    const row = await this.prisma.invoice.findFirst({
      where: { externalReference, status: { not: 'rejected' } },
      include: invoiceInclude,
    });
    return row === null ? null : toAggregate(row);
  }

  async creditNotesOf(invoiceId: string): Promise<Invoice[]> {
    const rows = await this.prisma.invoice.findMany({
      where: { referenceInvoiceId: invoiceId, docType: 'nota_credito', status: { not: 'rejected' } },
      include: invoiceInclude,
      orderBy: [{ issuedAt: 'asc' }, { number: 'asc' }],
    });
    return rows.map(toAggregate);
  }

  async issue(
    request: SeriesRequest,
    build: (numbering: Numbering) => Result<Invoice, DomainError>,
  ): Promise<Result<Invoice | null, DomainError>> {
    try {
      const invoice = await this.prisma.$transaction(async (tx) => {
        // Correlativo sin huecos: la fila de la serie queda bloqueada hasta el commit.
        const [series] = await tx.$queryRaw<{ id: string; series: string; next_number: number }[]>`
          SELECT id, series, next_number FROM invoice_series
           WHERE doc_type = ${request.docType}::billing_doc_type AND channel = ${request.channel}
             AND is_active AND (${request.prefix}::text IS NULL OR left(series, 1) = ${request.prefix}::text)
           ORDER BY series LIMIT 1 FOR UPDATE`;
        if (series === undefined) {
          throw new Rollback(
            DomainError.businessRule(
              'billing.series_missing',
              `No hay una serie activa de ${request.docType} para el canal ${request.channel}`,
              { ...request },
            ),
          );
        }
        const built = build({ series: series.series, number: series.next_number });
        if (!built.ok) throw new Rollback(built.error);
        await this.insert(tx, built.value);
        await tx.invoiceSeries.update({ where: { id: series.id }, data: { nextNumber: { increment: 1 } } });
        return built.value;
      });
      return ok(invoice);
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      if (isUniqueViolation(error)) return ok(null);
      throw error;
    }
  }

  private async insert(tx: Prisma.TransactionClient, invoice: Invoice): Promise<void> {
    const s = invoice.snapshot();
    const salesOrder =
      s.origin.salesOrderId === null
        ? null
        : await tx.salesOrder.findUnique({
            where: { id: s.origin.salesOrderId },
            select: { customerId: true },
          });
    // Borrador → líneas → en cola: el trigger solo admite líneas mientras es borrador.
    await tx.invoice.create({
      data: {
        id: s.id,
        docType: s.docType as BillingDocType,
        sunatDocCode: invoice.sunatDocCode,
        series: s.series,
        number: s.number,
        issueDate: dateOf(s.issueDate),
        issuedAt: s.issuedAt,
        customerId: salesOrder?.customerId ?? null,
        customerDocType: s.customer.documentType,
        customerDocNumber: s.customer.documentNumber,
        customerName: s.customer.name,
        customerAddress: s.customer.address,
        customerEmail: s.customer.email,
        currency: s.currency,
        taxableBaseCents: s.totals.taxableBaseCents,
        exemptCents: s.totals.exemptCents,
        unaffectedCents: s.totals.unaffectedCents,
        freeCents: s.totals.freeCents,
        igvCents: s.totals.igvCents,
        totalDiscountCents: s.totals.totalDiscountCents,
        totalCents: s.totals.totalCents,
        salesOrderId: s.origin.salesOrderId,
        referenceInvoiceId: s.reference?.invoiceId ?? null,
        noteReasonCode: s.noteReasonCode,
        noteReason: s.noteReason,
        externalReference: s.externalReference,
        shipmentId: s.shipmentId,
        paymentForm: s.payment.form,
        netPendingCents: s.payment.netPendingCents,
        withholdingCents: s.payment.withholdingCents,
        status: 'draft',
        nextAttemptAt: s.nextAttemptAt,
        installments: {
          create: s.payment.installments.map((installment) => ({
            installmentNumber: installment.number,
            dueDate: dateOf(installment.dueDate),
            amountCents: installment.amountCents,
          })),
        },
        lines: {
          create: s.lines.map((line) => ({
            lineNumber: line.lineNumber,
            salesOrderLineId: line.salesOrderLineId,
            variantId: line.variantId,
            sku: line.sku,
            description: line.description,
            uomCode: line.uomCode,
            quantity: line.quantity,
            unitValue: microsToDecimal(line.unitValueMicros),
            unitPrice: microsToDecimal(line.unitPriceMicros),
            discountCents: line.discountCents,
            taxableBaseCents: line.taxableBaseCents,
            igvCents: line.igvCents,
            totalCents: line.totalCents,
            igvAffectationCode: line.igvAffectationCode,
            isFree: line.isFree,
            referenceUnitValue:
              line.referenceUnitValueMicros === null ? null : microsToDecimal(line.referenceUnitValueMicros),
          })),
        },
      },
    });
    await tx.invoice.update({ where: { id: s.id }, data: { status: s.status } });
    await writeStatusEvents(tx, invoice);
    if (s.docType === 'nota_credito' || s.origin.salesOrderId === null) return;
    // Lo facturado de cada línea (venta directa: solo las del despacho).
    const lineIds = s.lines.flatMap((line) =>
      line.salesOrderLineId === null ? [] : [line.salesOrderLineId],
    );
    await tx.$executeRaw`
      UPDATE sales_order_lines SET quantity_invoiced = quantity WHERE id = ANY(${lineIds}::uuid[])`;
    if (s.origin.channel === 'b2b') await this.createReceivable(tx, invoice, salesOrder?.customerId ?? null);
  }

  /**
   * Cuenta por cobrar al cliente de la venta directa (doc 15 §6.2), en la misma transacción que la
   * factura y con **sus mismas cuotas** (§5.2: una sola fuente). Al contado, una cuota que vence
   * el día de emisión. Lo que retendrá el cliente agente de retención no se cobra.
   */
  private async createReceivable(
    tx: Prisma.TransactionClient,
    invoice: Invoice,
    customerId: string | null,
  ): Promise<void> {
    const s = invoice.snapshot();
    const owed = s.totals.totalCents - s.payment.withholdingCents;
    const installments =
      s.payment.installments.length > 0
        ? s.payment.installments
        : [{ number: 1, dueDate: s.issueDate, amountCents: owed }];
    await tx.receivable.create({
      data: {
        id: this.ids.next(),
        debtorKind: 'customer',
        customerId,
        salesOrderId: s.origin.salesOrderId,
        invoiceId: s.id,
        currency: s.currency,
        totalCents: s.totals.totalCents,
        withheldCents: s.payment.withholdingCents,
        balanceCents: owed,
        status: 'open',
        dueDate: dateOf(installments[installments.length - 1]!.dueDate),
        installments: {
          create: installments.map((installment) => ({
            id: this.ids.next(),
            installmentNumber: installment.number,
            dueDate: dateOf(installment.dueDate),
            amountCents: installment.amountCents,
          })),
        },
      },
    });
  }

  async claimDue(now: Date, limit: number, leaseUntil: Date): Promise<ClaimedInvoice[]> {
    const ids = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM invoices
         WHERE status IN ('queued', 'sent') AND next_attempt_at <= ${now}
         ORDER BY next_attempt_at, created_at
         LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      const claimed = rows.map((row) => row.id);
      if (claimed.length > 0) {
        await tx.invoice.updateMany({ where: { id: { in: claimed } }, data: { nextAttemptAt: leaseUntil } });
      }
      return claimed;
    });
    if (ids.length === 0) return [];
    const rows = await this.prisma.invoice.findMany({
      where: { id: { in: ids } },
      include: invoiceInclude,
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      invoice: toAggregate(row),
      referenceStatus: (row.referenceInvoice?.status ?? null) as InvoiceStatus | null,
    }));
  }

  async save(changes: readonly InvoiceChange[], messages: readonly BillingMessage[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      for (const { invoice, expectedVersion } of changes) {
        const updated = await tx.invoice.updateMany({
          where: { id: invoice.id, version: expectedVersion },
          data: { ...stateData(invoice), version: { increment: 1 } },
        });
        if (updated.count === 0) throw new ConcurrencyConflictError('Invoice', invoice.id);
        await writeStatusEvents(tx, invoice);
      }
      await writeOutbox(
        tx,
        messages.map((message) => ({ ...message, aggregateType: 'Invoice' })),
      );
    });
  }
}

/** El pedido de venta del e-commerce como lo factura `billing`. */
@Injectable()
export class SalesBillableOrders implements BillableOrders {
  constructor(
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly prisma: PrismaService,
  ) {}

  async forShipment(shipmentId: string): Promise<BillableShipment | null> {
    const shipment = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      select: {
        salesOrderId: true,
        items: { select: { salesOrderLineId: true } },
        salesOrder: { select: { channel: true, customer: { select: { isWithholdingAgent: true } } } },
      },
    });
    if (shipment === null || shipment.salesOrder.channel !== 'b2b') return null;
    const order = await this.orders.findById(shipment.salesOrderId);
    if (order === null) return null;
    const s = order.snapshot();
    const shipped = new Set(shipment.items.map((item) => item.salesOrderLineId));
    const lines = s.lines.filter((line) => shipped.has(line.id));
    return {
      shipmentId,
      termsDays: s.paymentTermsDays ?? 0,
      isWithholdingAgent: shipment.salesOrder.customer?.isWithholdingAgent ?? false,
      order: {
        salesOrderId: s.id,
        channel: 'b2b',
        externalOrderId: s.externalReference,
        currency: s.currency,
        invoiceKind: s.invoiceKind,
        customer: {
          documentType: s.buyer.documentType,
          documentNumber: s.buyer.documentNumber,
          name: s.buyer.name,
          address: s.buyer.fiscalAddress,
          email: s.buyer.email,
        },
        shipping: null,
        taxCents: lines.reduce((sum, line) => sum + line.taxCents, 0),
        lines: lines.map(billableLine),
      },
    };
  }

  async forEcommerceOrder(orderId: string): Promise<BillableOrder | null> {
    const order = await this.orders.findByExternal('ecommerce', orderId);
    return order === null ? null : toBillable(order.snapshot());
  }

  async forSalesOrder(salesOrderId: string): Promise<BillableOrder | null> {
    const order = await this.orders.findById(salesOrderId);
    // La venta directa se factura por despacho (`forShipment`).
    if (order === null || order.snapshot().channel === 'b2b') return null;
    return toBillable(order.snapshot());
  }
}

function toBillable(s: SalesOrderProps): BillableOrder {
  // Un pedido de la tienda siempre trae su envío (aunque sea gratis).
  const shipping = s.shipping ?? { methodName: 'Envío', priceCents: 0, discountCents: 0 };
  return {
    salesOrderId: s.id,
    channel: s.channel,
    externalOrderId: s.externalReference,
    currency: s.currency,
    invoiceKind: s.invoiceKind,
    customer: {
      documentType: s.buyer.documentType,
      documentNumber: s.buyer.documentNumber,
      name: s.buyer.name,
      address: s.buyer.fiscalAddress,
      // En caja el correo es opcional.
      email: s.buyer.email === '' ? null : s.buyer.email,
    },
    shipping: {
      methodName: shipping.methodName,
      priceCents: shipping.priceCents,
      discountCents: shipping.discountCents,
    },
    taxCents: s.totals.taxCents,
    lines: s.lines.map(billableLine),
  };
}

function billableLine(line: SalesOrderProps['lines'][number]): BillableOrderLine {
  return {
    salesOrderLineId: line.id,
    externalLineId: line.externalLineId,
    variantId: line.variantId,
    sku: line.sku,
    description: line.description,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents,
    discountCents: line.discountCents,
    totalCents: line.totalCents,
    taxCategory: line.taxCategory,
    taxCents: line.taxCents,
    isGift: line.isGift,
    referenceUnitPriceCents: line.referenceUnitPriceCents,
  };
}

/** Tasa del IGV vigente desde `settings` (tax_parameters.igv_rate). */
@Injectable()
export class SettingsTaxRates implements TaxRates {
  constructor(private readonly queryBus: QueryBus) {}

  async igvRateBasisPoints(on: IsoDate): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', 'igv_rate', on),
    );
    return setting.ok && setting.value.decimalValue !== null
      ? rateToBasisPoints(setting.value.decimalValue)
      : null;
  }

  async withholdingRule(on: IsoDate): Promise<WithholdingRule | null> {
    const lookup = (key: string): Promise<Result<Setting, DomainError>> =>
      this.queryBus.execute(new GetEffectiveSettingQuery('tax_parameter', key, on));
    const [rate, minimum] = await Promise.all([
      lookup('igv_withholding_rate'),
      lookup('igv_withholding_min_amount'),
    ]);
    if (!rate.ok || !minimum.ok || rate.value.decimalValue === null || minimum.value.decimalValue === null)
      return null;
    return {
      rateBasisPoints: rateToBasisPoints(rate.value.decimalValue),
      minAmountCents: Math.round(Number(minimum.value.decimalValue) * 100),
    };
  }
}

/** Emisor: la fila única de `company`. */
@Injectable()
export class PrismaIssuerDirectory implements IssuerDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async current(): Promise<Issuer | null> {
    const company = await this.prisma.company.findUnique({ where: { id: 1 } });
    return company === null
      ? null
      : {
          ruc: company.ruc,
          legalName: company.legalName,
          tradeName: company.tradeName,
          fiscalAddress: company.fiscalAddress,
          ubigeoCode: company.ubigeoCode,
        };
  }
}

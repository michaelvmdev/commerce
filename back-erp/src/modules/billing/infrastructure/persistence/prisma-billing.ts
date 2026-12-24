import { Inject, Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ConcurrencyConflictError, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, rateToBasisPoints } from '@commerce/peru';
import { Prisma } from '../../../../generated/prisma/client';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../../../sales/domain/repositories';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type BillableOrders,
  type BillingMessage,
  type ClaimedInvoice,
  type InvoiceChange,
  type InvoiceRepository,
  type Issuer,
  type IssuerDirectory,
  type SeriesRequest,
  type TaxRates,
} from '../../application/ports';
import {
  type BillableOrder,
  type BillingChannel,
  type BillingDocType,
  type CreditNoteReasonCode,
  type CustomerDocumentType,
  Invoice,
  type InvoiceLine,
  type InvoiceStatus,
  type Numbering,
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
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Invoice | null> {
    const row = await this.prisma.invoice.findUnique({ where: { id }, include: invoiceInclude });
    return row === null ? null : toAggregate(row);
  }

  async findForSalesOrder(salesOrderId: string): Promise<Invoice | null> {
    const row = await this.prisma.invoice.findFirst({
      where: { salesOrderId, docType: { in: ['boleta', 'factura'] }, status: { not: 'rejected' } },
      include: invoiceInclude,
    });
    return row === null ? null : toAggregate(row);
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
        status: 'draft',
        nextAttemptAt: s.nextAttemptAt,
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
    if (s.docType !== 'nota_credito' && s.origin.salesOrderId !== null) {
      await tx.$executeRaw`
        UPDATE sales_order_lines SET quantity_invoiced = quantity
         WHERE sales_order_id = ${s.origin.salesOrderId}::uuid`;
    }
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
  constructor(@Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository) {}

  async forEcommerceOrder(orderId: string): Promise<BillableOrder | null> {
    const order = await this.orders.findByExternal('ecommerce', orderId);
    if (order === null) return null;
    const s = order.snapshot();
    // Un pedido de la tienda siempre trae su envío (aunque sea gratis).
    const shipping = s.shipping ?? { methodName: 'Envío', priceCents: 0, discountCents: 0 };
    return {
      salesOrderId: s.id,
      channel: 'ecommerce',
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
      shipping: {
        methodName: shipping.methodName,
        priceCents: shipping.priceCents,
        discountCents: shipping.discountCents,
      },
      taxCents: s.totals.taxCents,
      lines: s.lines.map((line) => ({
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
      })),
    };
  }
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

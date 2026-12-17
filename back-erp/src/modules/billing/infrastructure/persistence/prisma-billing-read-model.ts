import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type BillingReadModel,
  formatInvoiceNumber,
  type InvoiceDetail,
  type InvoiceFilter,
  type InvoiceRow,
  type Page,
} from '../../application/queries';
import { type InvoiceStatus } from '../../domain/invoice';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FULL_NUMBER = /^([A-Z0-9]{4})-0*(\d{1,8})$/i;

const rowInclude = {
  salesOrder: { select: { id: true, number: true } },
  referenceInvoice: { select: { id: true, series: true, number: true, status: true } },
} satisfies Prisma.InvoiceInclude;

type Row = Prisma.InvoiceGetPayload<{ include: typeof rowInclude }>;

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

function toRow(row: Row): InvoiceRow {
  return {
    id: row.id,
    docType: row.docType,
    series: row.series,
    number: row.number,
    fullNumber: formatInvoiceNumber(row.series, row.number),
    issueDate: row.issueDate.toISOString().slice(0, 10),
    status: row.status as InvoiceStatus,
    customerName: row.customerName,
    customerDocument: row.customerDocNumber,
    currency: row.currency,
    totalCents: Number(row.totalCents),
    igvCents: Number(row.igvCents),
    salesOrder: row.salesOrder,
    reference:
      row.referenceInvoice === null
        ? null
        : formatInvoiceNumber(row.referenceInvoice.series, row.referenceInvoice.number),
    retryCount: row.retryCount,
    lastError: row.lastError,
  };
}

@Injectable()
export class PrismaBillingReadModel implements BillingReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async invoices(filter: InvoiceFilter): Promise<Page<InvoiceRow>> {
    const text = filter.text?.trim() ?? '';
    const fullNumber = FULL_NUMBER.exec(text);
    const where: Prisma.InvoiceWhereInput = {
      docType: filter.docType ?? undefined,
      status: filter.status ?? undefined,
      salesOrderId: filter.salesOrderId ?? undefined,
      issueDate: {
        gte: filter.from === null ? undefined : day(filter.from),
        lte: filter.to === null ? undefined : day(filter.to),
      },
      OR:
        text.length === 0
          ? undefined
          : fullNumber !== null
            ? [{ series: fullNumber[1]?.toUpperCase(), number: Number(fullNumber[2]) }]
            : [{ customerName: { contains: text, mode: 'insensitive' } }, { customerDocNumber: text }],
    };
    const [total, rows] = await Promise.all([
      this.prisma.invoice.count({ where }),
      this.prisma.invoice.findMany({
        where,
        orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: rowInclude,
      }),
    ]);
    return { items: rows.map(toRow), total, page: filter.page, pageSize: filter.pageSize };
  }

  async invoice(id: string): Promise<InvoiceDetail | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.invoice.findUnique({
      where: { id },
      include: {
        ...rowInclude,
        lines: { orderBy: { lineNumber: 'asc' } },
        notes: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, series: true, number: true, status: true, totalCents: true },
        },
        statusEvents: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (row === null) return null;
    return {
      ...toRow(row),
      sunatDocCode: row.sunatDocCode,
      customer: {
        documentType: row.customerDocType,
        documentNumber: row.customerDocNumber,
        name: row.customerName,
        address: row.customerAddress,
        email: row.customerEmail,
      },
      totals: {
        taxableBaseCents: Number(row.taxableBaseCents),
        exemptCents: Number(row.exemptCents),
        unaffectedCents: Number(row.unaffectedCents),
        freeCents: Number(row.freeCents),
        igvCents: Number(row.igvCents),
        totalDiscountCents: Number(row.totalDiscountCents),
        totalCents: Number(row.totalCents),
      },
      referenceInvoice:
        row.referenceInvoice === null
          ? null
          : {
              id: row.referenceInvoice.id,
              fullNumber: formatInvoiceNumber(row.referenceInvoice.series, row.referenceInvoice.number),
              status: row.referenceInvoice.status,
            },
      noteReasonCode: row.noteReasonCode,
      noteReason: row.noteReason,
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
      issuedAt: row.issuedAt,
      sentAt: row.sentAt,
      acceptedAt: row.acceptedAt,
      nextAttemptAt: row.nextAttemptAt,
      lines: row.lines.map((line) => ({
        lineNumber: line.lineNumber,
        sku: line.sku,
        description: line.description,
        uomCode: line.uomCode,
        quantity: Number(line.quantity.toString()),
        unitValue: line.unitValue.toFixed(6),
        unitPrice: line.unitPrice.toFixed(6),
        discountCents: Number(line.discountCents),
        taxableBaseCents: Number(line.taxableBaseCents),
        igvCents: Number(line.igvCents),
        totalCents: Number(line.totalCents),
        igvAffectationCode: line.igvAffectationCode,
        isFree: line.isFree,
        referenceUnitValue: line.referenceUnitValue?.toFixed(6) ?? null,
      })),
      notes: row.notes.map((note) => ({
        id: note.id,
        fullNumber: formatInvoiceNumber(note.series, note.number),
        status: note.status as InvoiceStatus,
        totalCents: Number(note.totalCents),
      })),
      history: row.statusEvents.map((event) => ({
        status: event.status as InvoiceStatus,
        code: event.code,
        message: event.message,
        occurredAt: event.occurredAt,
      })),
      version: row.version,
    };
  }
}

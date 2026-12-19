import { Injectable } from '@nestjs/common';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type AgingBucket,
  type DetractionFilter,
  type DetractionRow,
  type InvoiceFilter,
  type InvoiceRow,
  type InvoiceView,
  type Page,
  type PayableFilter,
  type PayableRow,
  type PayablesQueries,
} from '../../application/ports';
import {
  type InvoiceMatchStatus,
  type InvoiceStatus,
  type PayableStatus,
} from '../../domain/supplier-invoice';
import { dateOf, isoDate, isoDateOrNull } from './prisma-payables';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SERIES_NUMBER = /^([A-Z0-9]{4})-?0*(\d{1,8})$/i;
const OPEN_PAYABLE: PayableStatus[] = ['open', 'scheduled', 'partially_paid', 'on_hold'];

const optional = <T>(value: T | null): T | undefined => value ?? undefined;
const idFilter = (value: string | null): string | undefined =>
  value !== null && UUID.test(value) ? value : undefined;
const dateFilter = (value: IsoDate | null): Date | undefined => (value === null ? undefined : dateOf(value));
const paging = (page: number, pageSize: number) => ({ skip: (page - 1) * pageSize, take: pageSize });

/** `F001-123` busca por serie y número; otro texto, por proveedor (razón social o RUC). */
function invoiceSearch(q: string | null): Prisma.SupplierInvoiceWhereInput {
  const text = q?.trim() ?? '';
  if (text === '') return {};
  const document = SERIES_NUMBER.exec(text);
  if (document !== null) return { series: (document[1] ?? '').toUpperCase(), number: document[2] ?? '' };
  return {
    supplier: {
      OR: [{ legalName: { contains: text, mode: 'insensitive' } }, { documentNumber: { startsWith: text } }],
    },
  };
}

const ROW_INCLUDE = {
  supplier: { select: { id: true, legalName: true, documentNumber: true } },
  purchaseOrder: { select: { id: true, number: true } },
  payable: { select: { netToPayCents: true } },
} as const satisfies Prisma.SupplierInvoiceInclude;

type RowRecord = Prisma.SupplierInvoiceGetPayload<{ include: typeof ROW_INCLUDE }>;

function rowOf(row: RowRecord): InvoiceRow {
  return {
    id: row.id,
    number: `${row.series}-${row.number}`,
    supplier: row.supplier,
    purchaseOrder: row.purchaseOrder,
    issueDate: isoDate(row.issueDate),
    receivedAt: row.receivedAt.toISOString(),
    currency: row.currency,
    totalCents: Number(row.totalCents),
    netToPayCents: Number(row.payable?.netToPayCents ?? 0n),
    paymentForm: row.paymentForm,
    status: row.status as InvoiceStatus,
    matchStatus: row.matchStatus as InvoiceMatchStatus,
    approval: row.approvalStatus,
    conformityDeadline: isoDateOrNull(row.conformityDeadline),
    version: row.version,
  };
}

const DETRACTION_INCLUDE = {
  detractionType: { select: { sunatCode: true, ratePercent: true } },
  supplierInvoice: {
    select: {
      id: true,
      series: true,
      number: true,
      version: true,
      supplier: { select: { id: true, legalName: true, documentNumber: true } },
    },
  },
} as const satisfies Prisma.DetractionInclude;

type DetractionRecord = Prisma.DetractionGetPayload<{ include: typeof DETRACTION_INCLUDE }>;

function detractionOf(row: DetractionRecord, today: IsoDate): DetractionRow {
  const dueDate = isoDate(row.dueDate);
  const invoice = row.supplierInvoice;
  return {
    id: row.id,
    invoice: { id: invoice.id, number: `${invoice.series}-${invoice.number}`, version: invoice.version },
    supplier: invoice.supplier,
    code: row.detractionType.sunatCode,
    ratePercent: row.detractionType.ratePercent.toFixed(4),
    baseAmountCents: Number(row.baseAmountCents),
    amountCents: Number(row.amountCents),
    dueDate,
    status: row.status === 'pending' && dueDate < today ? 'overdue' : row.status,
    depositedAt: isoDateOrNull(row.depositedAt),
    certificateNumber: row.certificateNumber,
    depositAccount: row.depositAccount,
  };
}

function detractionWhere(status: DetractionFilter['status'], today: IsoDate): Prisma.DetractionWhereInput {
  const base: Prisma.DetractionWhereInput = { supplierInvoice: { status: { not: 'cancelled' } } };
  const day = dateOf(today);
  const byStatus: Record<string, Prisma.DetractionWhereInput> = {
    pending: { status: 'pending', dueDate: { gte: day } },
    overdue: { status: 'pending', dueDate: { lt: day } },
    deposited: { status: 'deposited' },
  };
  return { ...base, ...(status === null ? {} : byStatus[status]) };
}

function conformityOf(
  row: { isNegotiable: boolean; conformityStatus: string | null; conformityDeadline: Date | null },
  today: IsoDate,
): string | null {
  if (!row.isNegotiable) return null;
  if (row.conformityStatus === 'disconformity') return 'disconformity';
  return isoDateOrNull(row.conformityDeadline)! < today ? 'presumed' : 'pending';
}

@Injectable()
export class PrismaPayablesQueries implements PayablesQueries {
  constructor(private readonly prisma: PrismaService) {}

  async invoices(filter: InvoiceFilter): Promise<Page<InvoiceRow>> {
    const where: Prisma.SupplierInvoiceWhereInput = {
      status: optional(filter.status),
      matchStatus: optional(filter.matchStatus),
      supplierId: idFilter(filter.supplierId),
      issueDate: { gte: dateFilter(filter.from), lte: dateFilter(filter.to) },
      ...invoiceSearch(filter.q),
    };
    const [rows, total] = await Promise.all([
      this.prisma.supplierInvoice.findMany({
        where,
        include: ROW_INCLUDE,
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        ...paging(filter.page, filter.pageSize),
      }),
      this.prisma.supplierInvoice.count({ where }),
    ]);
    return { items: rows.map(rowOf), total };
  }

  async invoice(id: string, today: IsoDate): Promise<InvoiceView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.supplierInvoice.findUnique({
      where: { id },
      include: {
        ...ROW_INCLUDE,
        lines: {
          include: { match: true, variant: { select: { id: true, sku: true } } },
          orderBy: { lineNumber: 'asc' },
        },
        payable: { include: { installments: { orderBy: { installmentNumber: 'asc' } } } },
        detraction: { include: DETRACTION_INCLUDE },
        files: { select: { fileId: true, kind: true } },
      },
    });
    if (row === null) return null;
    const payable = row.payable!;
    const createdBy =
      row.createdByUserId === null
        ? null
        : await this.prisma.user.findUnique({
            where: { id: row.createdByUserId },
            select: { id: true, fullName: true },
          });
    return {
      ...rowOf(row),
      series: row.series,
      correlative: row.number,
      dueDate: isoDateOrNull(row.dueDate),
      taxPeriod: row.taxPeriod ?? '',
      exchangeRate: row.exchangeRate?.toFixed(6) ?? null,
      taxableBaseCents: Number(row.taxableBaseCents),
      igvCents: Number(row.igvCents),
      nonTaxableCents: Number(row.nonTaxableCents),
      iscCents: Number(row.iscCents),
      icbperCents: Number(row.icbperCents),
      otherTaxesCents: Number(row.otherTaxesCents),
      conformity: conformityOf(row, today),
      disconformityAt: row.disconformityAt?.toISOString() ?? null,
      disconformityReason: row.disconformityReason,
      approvalRequestId: row.approvalRequestId,
      statusReason: row.statusReason,
      notes: row.notes,
      createdBy: createdBy === null ? null : { id: createdBy.id, name: createdBy.fullName },
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      lines: row.lines.map((line) => ({
        lineNumber: line.lineNumber,
        description: line.description,
        quantity: line.quantity.toFixed(4),
        unitPrice: line.unitPrice.toFixed(6),
        taxableBaseCents: Number(line.taxableBaseCents),
        igvCents: Number(line.igvCents),
        totalCents: Number(line.totalCents),
        affectationCode: line.igvAffectationCode,
        variant: line.variant,
        purchaseOrderLineId: line.purchaseOrderLineId,
        match:
          line.match === null
            ? null
            : {
                result: line.match.result,
                priceDifferenceCents:
                  line.match.priceDifferenceCents === null ? null : Number(line.match.priceDifferenceCents),
                quantityDifference: line.match.quantityDifference?.toFixed(4) ?? null,
              },
      })),
      payable: {
        id: payable.id,
        netToPayCents: Number(payable.netToPayCents),
        paidCents: Number(payable.paidCents),
        status: payable.status as PayableStatus,
        holdReason: payable.holdReason,
        installments: payable.installments.map((installment) => ({
          number: installment.installmentNumber,
          dueDate: isoDate(installment.dueDate),
          amountCents: Number(installment.amountCents),
          paidCents: Number(installment.paidCents),
          status: installment.status as PayableStatus,
        })),
      },
      detraction: row.detraction === null ? null : detractionOf(row.detraction, today),
      files: row.files,
    };
  }

  async payables(filter: PayableFilter, today: IsoDate): Promise<Page<PayableRow>> {
    const day = dateOf(today);
    const where: Prisma.PayableWhereInput = {
      status: optional(filter.status),
      supplierId: idFilter(filter.supplierId),
      currency: optional(filter.currency),
      AND: [
        filter.overdue
          ? {
              status: { in: OPEN_PAYABLE },
              installments: { some: { dueDate: { lt: day }, status: { in: OPEN_PAYABLE } } },
            }
          : {},
        filter.dueTo === null ? {} : { installments: { some: { dueDate: { lte: dateOf(filter.dueTo) } } } },
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.payable.findMany({
        where,
        include: {
          supplier: { select: { id: true, legalName: true } },
          supplierInvoice: { select: { id: true, series: true, number: true } },
          installments: { where: { status: { in: OPEN_PAYABLE } }, orderBy: { dueDate: 'asc' }, take: 1 },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...paging(filter.page, filter.pageSize),
      }),
      this.prisma.payable.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        supplier: row.supplier,
        invoice:
          row.supplierInvoice === null
            ? null
            : {
                id: row.supplierInvoice.id,
                number: `${row.supplierInvoice.series}-${row.supplierInvoice.number}`,
              },
        currency: row.currency,
        totalCents: Number(row.totalCents),
        netToPayCents: Number(row.netToPayCents),
        paidCents: Number(row.paidCents),
        balanceCents: Number(row.netToPayCents - row.paidCents),
        status: row.status as PayableStatus,
        holdReason: row.holdReason,
        nextDueDate: isoDateOrNull(row.installments[0]?.dueDate ?? null),
      })),
      total,
    };
  }

  async aging(today: IsoDate): Promise<AgingBucket[]> {
    const rows = await this.prisma.$queryRaw<
      {
        currency: string;
        not_due: bigint;
        d30: bigint;
        d60: bigint;
        d90: bigint;
        over: bigint;
        on_hold: bigint;
      }[]
    >`
      WITH pending AS (
        SELECT p.currency, p.status = 'on_hold' AS held, (${today}::date - i.due_date) AS late,
               i.amount_cents - i.paid_cents AS balance
        FROM payable_installments i JOIN payables p ON p.id = i.payable_id
        WHERE p.status NOT IN ('paid', 'cancelled') AND i.amount_cents > i.paid_cents
      )
      SELECT currency,
        COALESCE(SUM(balance) FILTER (WHERE NOT held AND late <= 0), 0)::bigint AS not_due,
        COALESCE(SUM(balance) FILTER (WHERE NOT held AND late BETWEEN 1 AND 30), 0)::bigint AS d30,
        COALESCE(SUM(balance) FILTER (WHERE NOT held AND late BETWEEN 31 AND 60), 0)::bigint AS d60,
        COALESCE(SUM(balance) FILTER (WHERE NOT held AND late BETWEEN 61 AND 90), 0)::bigint AS d90,
        COALESCE(SUM(balance) FILTER (WHERE NOT held AND late > 90), 0)::bigint AS over,
        COALESCE(SUM(balance) FILTER (WHERE held), 0)::bigint AS on_hold
      FROM pending GROUP BY currency ORDER BY currency`;
    return rows.map((row) => ({
      currency: row.currency,
      notDueCents: Number(row.not_due),
      days1To30Cents: Number(row.d30),
      days31To60Cents: Number(row.d60),
      days61To90Cents: Number(row.d90),
      over90Cents: Number(row.over),
      onHoldCents: Number(row.on_hold),
    }));
  }

  async detractions(filter: DetractionFilter, today: IsoDate): Promise<Page<DetractionRow>> {
    const where = detractionWhere(filter.status, today);
    const [rows, total] = await Promise.all([
      this.prisma.detraction.findMany({
        where,
        include: DETRACTION_INCLUDE,
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        ...paging(filter.page, filter.pageSize),
      }),
      this.prisma.detraction.count({ where }),
    ]);
    return { items: rows.map((row) => detractionOf(row, today)), total };
  }
}

import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type CatalogEntryView,
  type Page,
  type PosReadModel,
  type RegisterView,
  type ReturnView,
  type SaleSummaryView,
  type SaleView,
  type SessionSummaryView,
  type SessionView,
} from '../../application/ports';
import { priceSql } from './prisma-pos';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (value: bigint | number | Prisma.Decimal | null | undefined): number =>
  value === null || value === undefined ? 0 : Number(value);
const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

const REGISTER_INCLUDE = {
  warehouse: { select: { id: true, code: true, name: true } },
  sessions: { where: { status: 'open' }, select: { id: true, number: true, cashierName: true } },
} as const;

type RegisterRow = Prisma.PosRegisterGetPayload<{ include: typeof REGISTER_INCLUDE }>;

const toRegisterView = (row: RegisterRow): RegisterView => ({
  id: row.id,
  code: row.code,
  name: row.name,
  warehouse: row.warehouse,
  priceListId: row.priceListId,
  isActive: row.isActive,
  cashOnHandCents: num(row.cashOnHandCents),
  openSession: row.sessions[0] ?? null,
  version: row.version,
});

const SESSION_INCLUDE = { register: { select: { code: true } } } as const;
type SessionRow = Prisma.PosSessionGetPayload<{ include: typeof SESSION_INCLUDE }>;

const toSessionSummary = (row: SessionRow): SessionSummaryView => ({
  id: row.id,
  number: row.number,
  registerId: row.registerId,
  registerCode: row.register.code,
  cashierName: row.cashierName,
  status: row.status,
  openedAt: row.openedAt.toISOString(),
  closedAt: iso(row.closedAt),
  differenceCents: row.differenceCents === null ? null : num(row.differenceCents),
});

const SALE_SUMMARY_INCLUDE = {
  session: { select: { number: true } },
  salesOrder: { select: { invoiceData: true } },
} as const;
type SaleSummaryRow = Prisma.PosSaleGetPayload<{ include: typeof SALE_SUMMARY_INCLUDE }>;

interface InvoiceData {
  documentType?: string;
  documentNumber?: string;
  name?: string;
}

const buyerOf = (data: unknown): InvoiceData =>
  typeof data === 'object' && data !== null ? (data as InvoiceData) : {};

const toSaleSummary = (row: SaleSummaryRow): SaleSummaryView => ({
  id: row.id,
  number: row.number,
  sessionNumber: row.session.number,
  status: row.status,
  totalCents: num(row.totalCents),
  customerName: buyerOf(row.salesOrder.invoiceData).name ?? '',
  createdAt: row.createdAt.toISOString(),
});

const RETURN_INCLUDE = {
  sale: { select: { number: true } },
  session: { select: { number: true } },
  lines: { include: { salesOrderLine: { select: { sku: true } } } },
  refunds: { orderBy: { lineNumber: 'asc' }, include: { payment: { select: { provider: true } } } },
} as const;
type ReturnRow = Prisma.PosReturnGetPayload<{ include: typeof RETURN_INCLUDE }>;

const toReturnView = (row: ReturnRow): ReturnView => ({
  id: row.id,
  number: row.number,
  kind: row.kind,
  status: row.status,
  saleId: row.saleId,
  saleNumber: row.sale.number,
  sessionNumber: row.session.number,
  reason: row.reason,
  amountCents: num(row.amountCents),
  lastError: row.lastError,
  createdAt: row.createdAt.toISOString(),
  lines: row.lines.map((line) => ({
    salesOrderLineId: line.salesOrderLineId,
    sku: line.salesOrderLine.sku,
    quantity: line.quantity,
    amountCents: num(line.amountCents),
    toStatus: line.toStatus,
  })),
  refunds: row.refunds.map((refund) => ({
    medium: refund.medium,
    provider: refund.payment?.provider ?? null,
    amountCents: num(refund.amountCents),
  })),
});

const paged = async <T>(
  page: number,
  pageSize: number,
  count: Promise<number>,
  items: Promise<T[]>,
): Promise<Page<T>> => {
  const [total, rows] = await Promise.all([count, items]);
  return { items: rows, page, pageSize, total };
};

@Injectable()
export class PrismaPosReadModel implements PosReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async registers(): Promise<RegisterView[]> {
    const rows = await this.prisma.posRegister.findMany({
      include: REGISTER_INCLUDE,
      orderBy: { code: 'asc' },
    });
    return rows.map(toRegisterView);
  }

  async register(id: string): Promise<RegisterView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posRegister.findUnique({ where: { id }, include: REGISTER_INCLUDE });
    return row === null ? null : toRegisterView(row);
  }

  async catalog(registerId: string, q: string, limit: number, at: Date): Promise<CatalogEntryView[] | null> {
    if (!UUID.test(registerId)) return null;
    const register = await this.prisma.posRegister.findUnique({
      where: { id: registerId },
      select: { warehouseId: true, priceListId: true },
    });
    if (register === null) return null;
    const text = q.trim();
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        sku: string;
        barcode: string | null;
        name: string;
        tax_category: string;
        price_cents: bigint | null;
        available: Prisma.Decimal | null;
      }[]
    >`
      SELECT v.id, v.sku, v.barcode, v.name, v.tax_category::text AS tax_category,
             ${priceSql(register.priceListId, at)} AS price_cents,
             (SELECT ws.on_hand - ws.blocked - ws.reserved FROM warehouse_stocks ws
               WHERE ws.variant_id = v.id AND ws.warehouse_id = ${register.warehouseId}::uuid) AS available
        FROM variants v
       WHERE v.status = 'active' AND v.is_sellable AND v.is_stockable
         AND (upper(v.sku) = upper(${text}) OR v.barcode = ${text}
              OR v.sku ILIKE ${like} OR v.name ILIKE ${like})
       ORDER BY (upper(v.sku) = upper(${text}) OR v.barcode = ${text}) DESC, v.sku
       LIMIT ${limit}`;
    return rows.map((row) => ({
      variantId: row.id,
      sku: row.sku,
      barcode: row.barcode,
      name: row.name,
      unitPriceCents: row.price_cents === null ? null : num(row.price_cents),
      taxCategory: row.tax_category,
      availableUnits: Math.max(0, num(row.available)),
    }));
  }

  sessions(filter: {
    registerId: string | null;
    status: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<SessionSummaryView>> {
    const where: Prisma.PosSessionWhereInput = {
      ...(filter.registerId === null ? {} : { registerId: filter.registerId }),
      ...(filter.status === null ? {} : { status: filter.status }),
    };
    return paged(
      filter.page,
      filter.pageSize,
      this.prisma.posSession.count({ where }),
      this.prisma.posSession
        .findMany({
          where,
          include: SESSION_INCLUDE,
          orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
          skip: (filter.page - 1) * filter.pageSize,
          take: filter.pageSize,
        })
        .then((rows) => rows.map(toSessionSummary)),
    );
  }

  async session(id: string): Promise<SessionView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posSession.findUnique({
      where: { id },
      include: { ...SESSION_INCLUDE, movements: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    });
    if (row === null) return null;
    const [sales, returns, byMedium, invoices] = await Promise.all([
      this.prisma.$queryRaw<
        { count: bigint; total: bigint | null; pending: bigint; change: bigint | null }[]
      >`
        SELECT count(*) AS count, sum(total_cents) AS total, count(*) FILTER (WHERE status = 'pending') AS pending,
               sum(change_cents) AS change
          FROM pos_sales WHERE session_id = ${id}::uuid`,
      this.prisma.$queryRaw<{ count: bigint; total: bigint | null }[]>`
        SELECT count(*) AS count, sum(amount_cents) AS total FROM pos_returns WHERE session_id = ${id}::uuid`,
      this.prisma.$queryRaw<
        { medium: string; provider: string | null; collected: bigint; refunded: bigint }[]
      >`
        SELECT q.medium, q.provider, sum(q.collected)::bigint AS collected, sum(q.refunded)::bigint AS refunded
          FROM (
            SELECT p.medium, p.provider, p.amount_cents AS collected, 0::bigint AS refunded
              FROM pos_payments p JOIN pos_sales s ON s.id = p.sale_id WHERE s.session_id = ${id}::uuid
            UNION ALL
            SELECT f.medium, p.provider, 0::bigint, f.amount_cents
              FROM pos_refunds f JOIN pos_returns r ON r.id = f.return_id
              LEFT JOIN pos_payments p ON p.id = f.payment_id
             WHERE r.session_id = ${id}::uuid) q
         GROUP BY q.medium, q.provider
         ORDER BY q.medium, q.provider NULLS FIRST`,
      this.prisma.$queryRaw<{ doc_type: string; count: bigint; total: bigint | null }[]>`
        SELECT i.doc_type::text AS doc_type, count(*) AS count, sum(i.total_cents) AS total
          FROM invoices i
         WHERE i.sales_order_id IN (SELECT sales_order_id FROM pos_sales WHERE session_id = ${id}::uuid)
           AND i.status <> 'rejected'
         GROUP BY i.doc_type ORDER BY i.doc_type`,
    ]);
    return {
      ...toSessionSummary(row),
      cashierUserId: row.cashierUserId,
      previousCashCents: num(row.previousCashCents),
      openingFloatCents: num(row.openingFloatCents),
      sales: {
        count: num(sales[0]?.count),
        totalCents: num(sales[0]?.total),
        pendingCount: num(sales[0]?.pending),
      },
      returns: { count: num(returns[0]?.count), totalCents: num(returns[0]?.total) },
      byMedium: byMedium.map((m) => ({
        medium: m.medium,
        provider: m.provider,
        collectedCents: num(m.collected),
        refundedCents: num(m.refunded),
      })),
      changeCents: num(sales[0]?.change),
      movements: row.movements.map((m) => ({
        id: m.id,
        kind: m.kind,
        amountCents: num(m.amountCents),
        reason: m.reason,
        createdAt: m.createdAt.toISOString(),
      })),
      invoices: invoices.map((i) => ({ docType: i.doc_type, count: num(i.count), totalCents: num(i.total) })),
      closing:
        row.status === 'closed'
          ? {
              expectedCashCents: num(row.expectedCashCents),
              countedCashCents: num(row.countedCashCents),
              differenceCents: num(row.differenceCents),
              depositCents: num(row.depositCents),
              notes: row.closingNotes,
              closedByName: row.closedByName ?? '',
            }
          : null,
      version: row.version,
    };
  }

  sales(filter: {
    sessionId: string | null;
    status: string | null;
    q: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<SaleSummaryView>> {
    const q = filter.q?.trim() ?? '';
    const where: Prisma.PosSaleWhereInput = {
      ...(filter.sessionId === null ? {} : { sessionId: filter.sessionId }),
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(q === ''
        ? {}
        : {
            OR: [
              { number: { equals: q.toUpperCase() } },
              { payments: { some: { operationNumber: q } } },
              { salesOrder: { customer: { documentNumber: q } } },
              { salesOrder: { customer: { name: { contains: q, mode: 'insensitive' } } } },
            ],
          }),
    };
    return paged(
      filter.page,
      filter.pageSize,
      this.prisma.posSale.count({ where }),
      this.prisma.posSale
        .findMany({
          where,
          include: SALE_SUMMARY_INCLUDE,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (filter.page - 1) * filter.pageSize,
          take: filter.pageSize,
        })
        .then((rows) => rows.map(toSaleSummary)),
    );
  }

  async sale(id: string): Promise<SaleView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posSale.findUnique({
      where: { id },
      include: {
        session: { select: { number: true } },
        payments: { orderBy: { lineNumber: 'asc' } },
        returns: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, number: true, kind: true, amountCents: true },
        },
        salesOrder: {
          select: {
            invoiceKind: true,
            invoiceData: true,
            lines: { orderBy: { lineNumber: 'asc' } },
            invoices: {
              orderBy: { createdAt: 'asc' },
              select: { id: true, docType: true, series: true, number: true, status: true, totalCents: true },
            },
          },
        },
      },
    });
    if (row === null) return null;
    const buyer = buyerOf(row.salesOrder.invoiceData);
    return {
      id: row.id,
      number: row.number,
      sessionNumber: row.session.number,
      status: row.status,
      totalCents: num(row.totalCents),
      customerName: buyer.name ?? '',
      createdAt: row.createdAt.toISOString(),
      salesOrderId: row.salesOrderId,
      invoiceKind: row.salesOrder.invoiceKind,
      customer: {
        documentType: buyer.documentType ?? '',
        documentNumber: buyer.documentNumber ?? '',
        name: buyer.name ?? '',
      },
      changeCents: num(row.changeCents),
      lastError: row.lastError,
      lines: row.salesOrder.lines.map((line) => ({
        salesOrderLineId: line.id,
        sku: line.sku,
        description: line.description,
        quantity: num(line.quantity),
        quantityReturned: num(line.quantityReturned),
        unitPriceCents: num(line.unitPriceCents),
        discountCents: num(line.discountCents),
        totalCents: num(line.totalCents),
        taxCents: num(line.taxCents),
      })),
      payments: row.payments.map((payment) => ({
        id: payment.id,
        medium: payment.medium,
        provider: payment.provider,
        amountCents: num(payment.amountCents),
        tenderedCents: payment.tenderedCents === null ? null : num(payment.tenderedCents),
        operationNumber: payment.operationNumber,
        cardBrand: payment.cardBrand,
        cardLast4: payment.cardLast4,
      })),
      invoices: row.salesOrder.invoices.map((invoice) => ({
        id: invoice.id,
        docType: invoice.docType,
        number: `${invoice.series}-${invoice.number}`,
        status: invoice.status,
        totalCents: num(invoice.totalCents),
      })),
      returns: row.returns.map((r) => ({
        id: r.id,
        number: r.number,
        kind: r.kind,
        amountCents: num(r.amountCents),
      })),
    };
  }

  returns(filter: {
    saleId: string | null;
    sessionId: string | null;
    status: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<ReturnView>> {
    const where: Prisma.PosReturnWhereInput = {
      ...(filter.saleId === null ? {} : { saleId: filter.saleId }),
      ...(filter.sessionId === null ? {} : { sessionId: filter.sessionId }),
      ...(filter.status === null ? {} : { status: filter.status }),
    };
    return paged(
      filter.page,
      filter.pageSize,
      this.prisma.posReturn.count({ where }),
      this.prisma.posReturn
        .findMany({
          where,
          include: RETURN_INCLUDE,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (filter.page - 1) * filter.pageSize,
          take: filter.pageSize,
        })
        .then((rows) => rows.map(toReturnView)),
    );
  }

  async return(id: string): Promise<ReturnView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posReturn.findUnique({ where: { id }, include: RETURN_INCLUDE });
    return row === null ? null : toReturnView(row);
  }
}

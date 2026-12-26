import { Inject, Injectable } from '@nestjs/common';

import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type AccountView,
  type ListingView,
  MARKETPLACE_GATEWAYS,
  type MarketplaceGateways,
  type MarketplacesReadModel,
  type OrderSummaryView,
  type OrderView,
  type Page,
} from '../../application/ports';
import { type SyncStatus } from '../../domain/listing';
import { type MarketplaceProvider } from '../../domain/marketplace-account';
import { type MarketplaceOrderStatus } from '../../domain/marketplace-order';
import { toListing } from './prisma-marketplaces';

const ACCOUNT_INCLUDE = { priceList: { select: { id: true, code: true, name: true } } } as const;

const ORDER_INCLUDE = {
  account: { select: { id: true, code: true } },
  salesOrder: { select: { id: true, number: true, status: true } },
} as const;

type OrderRow = Prisma.MarketplaceOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

const buyerNameOf = (payload: unknown): string | null => {
  if (typeof payload !== 'object' || payload === null) return null;
  const buyer = (payload as { buyer?: { name?: unknown } }).buyer;
  return typeof buyer?.name === 'string' ? buyer.name : null;
};

function toSummary(row: OrderRow): OrderSummaryView {
  return {
    id: row.id,
    account: row.account,
    externalOrderId: row.externalOrderId,
    source: row.source as OrderSummaryView['source'],
    status: row.status as MarketplaceOrderStatus,
    placedAt: row.placedAt,
    totalCents: Number(row.totalCents),
    buyerName: buyerNameOf(row.payload),
    salesOrder: row.salesOrder,
    attempts: row.attempts,
    lastError: row.lastError,
    shipmentReportedAt: row.shipmentReportedAt,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class PrismaMarketplacesReadModel implements MarketplacesReadModel {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(MARKETPLACE_GATEWAYS) private readonly gateways: MarketplaceGateways,
  ) {}

  async accounts(): Promise<AccountView[]> {
    const rows = await this.prisma.marketplaceAccount.findMany({
      include: ACCOUNT_INCLUDE,
      orderBy: { code: 'asc' },
    });
    return Promise.all(rows.map((row) => this.toAccountView(row)));
  }

  async account(id: string): Promise<AccountView | null> {
    const row = await this.prisma.marketplaceAccount.findUnique({ where: { id }, include: ACCOUNT_INCLUDE });
    return row === null ? null : this.toAccountView(row);
  }

  private async toAccountView(
    row: Prisma.MarketplaceAccountGetPayload<{ include: typeof ACCOUNT_INCLUDE }>,
  ): Promise<AccountView> {
    const [total, failed, paused, failedOrders, toReport] = await Promise.all([
      this.prisma.marketplaceListing.count({ where: { accountId: row.id } }),
      this.prisma.marketplaceListing.count({ where: { accountId: row.id, syncStatus: 'failed' } }),
      this.prisma.marketplaceListing.count({ where: { accountId: row.id, status: 'paused' } }),
      this.prisma.marketplaceOrder.count({ where: { accountId: row.id, status: 'failed' } }),
      this.prisma.marketplaceOrder.count({
        where: {
          accountId: row.id,
          status: 'imported',
          shipmentReportedAt: null,
          salesOrder: { shipments: { some: { dispatchedAt: { not: null }, status: { not: 'cancelled' } } } },
        },
      }),
    ]);
    const provider = row.provider as MarketplaceProvider;
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      provider,
      hasAdapter: this.gateways.for(provider) !== null,
      isActive: row.isActive,
      stockBufferUnits: row.stockBufferUnits,
      priceList: row.priceList,
      settlementDays: row.settlementDays,
      lastOrderSyncAt: row.lastOrderSyncAt,
      lastOfferSyncAt: row.lastOfferSyncAt,
      listings: { total, failed, paused },
      orders: { failed: failedOrders, toReport },
      version: row.version,
    };
  }

  async listings(filter: {
    accountId: string;
    q: string | null;
    syncStatus: SyncStatus | null;
    page: number;
    pageSize: number;
  }): Promise<Page<ListingView>> {
    const q = filter.q?.trim() ?? '';
    const where: Prisma.MarketplaceListingWhereInput = {
      accountId: filter.accountId,
      ...(filter.syncStatus === null ? {} : { syncStatus: filter.syncStatus }),
      ...(q === ''
        ? {}
        : {
            OR: [
              { externalSku: { contains: q, mode: 'insensitive' } },
              { externalListingId: { contains: q, mode: 'insensitive' } },
              { variant: { sku: { contains: q, mode: 'insensitive' } } },
              { variant: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.marketplaceListing.findMany({
        where,
        include: { variant: { select: { sku: true, name: true } } },
        orderBy: [{ syncStatus: 'asc' }, { externalSku: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.marketplaceListing.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({ ...toListing(row), sku: row.variant.sku, variantName: row.variant.name })),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async orders(filter: {
    accountId: string | null;
    status: MarketplaceOrderStatus | null;
    q: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<OrderSummaryView>> {
    const q = filter.q?.trim() ?? '';
    const where: Prisma.MarketplaceOrderWhereInput = {
      ...(filter.accountId === null ? {} : { accountId: filter.accountId }),
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(q === ''
        ? {}
        : {
            OR: [
              { externalOrderId: { contains: q, mode: 'insensitive' } },
              { salesOrder: { number: { contains: q, mode: 'insensitive' } } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.marketplaceOrder.findMany({
        where,
        include: ORDER_INCLUDE,
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.marketplaceOrder.count({ where }),
    ]);
    return { items: rows.map(toSummary), total, page: filter.page, pageSize: filter.pageSize };
  }

  async order(id: string): Promise<OrderView | null> {
    const row = await this.prisma.marketplaceOrder.findUnique({ where: { id }, include: ORDER_INCLUDE });
    if (row === null) return null;
    const [invoices, receivable] = await Promise.all([
      row.salesOrderId === null
        ? Promise.resolve([])
        : this.prisma.invoice.findMany({
            where: { salesOrderId: row.salesOrderId },
            select: { id: true, series: true, number: true, docType: true, status: true },
            orderBy: { issuedAt: 'asc' },
          }),
      this.prisma.receivable.findUnique({
        where: {
          pspProvider_externalChargeId: {
            pspProvider: row.account.code.toLowerCase(),
            externalChargeId: row.externalOrderId,
          },
        },
        select: { id: true, totalCents: true, balanceCents: true, status: true },
      }),
    ]);
    return {
      ...toSummary(row),
      payload: row.payload,
      nextAttemptAt: row.nextAttemptAt,
      cancelledAt: row.cancelledAt,
      cancelReason: row.cancelReason,
      invoices: invoices.map((invoice) => ({
        id: invoice.id,
        number: `${invoice.series}-${invoice.number}`,
        docType: invoice.docType,
        status: invoice.status,
      })),
      receivable:
        receivable === null
          ? null
          : {
              id: receivable.id,
              totalCents: Number(receivable.totalCents),
              balanceCents: Number(receivable.balanceCents),
              status: receivable.status,
            },
    };
  }
}

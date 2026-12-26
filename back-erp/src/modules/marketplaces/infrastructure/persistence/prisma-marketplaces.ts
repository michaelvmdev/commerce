import { Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ConcurrencyConflictError, type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate, rateToBasisPoints } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type ListingCreateOutcome,
  type ListingRecord,
  type ListingRepository,
  type ListingWithFacts,
  type MarketplaceAccountRepository,
  type MarketplaceOrderRecord,
  type MarketplaceOrderRepository,
  type MarketplaceReferenceData,
  type ShipmentToReport,
} from '../../application/ports';
import { type ListingStatus, retryDelayMs, type SyncStatus } from '../../domain/listing';
import { MarketplaceAccount, type MarketplaceProvider } from '../../domain/marketplace-account';
import {
  type LineMatch,
  type MarketplaceOrderSource,
  type MarketplaceOrderStatus,
  ORDER_LIMITS,
  type TaxCategory,
  type UbigeoNames,
} from '../../domain/marketplace-order';

const isUnique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const uniqueTarget = (error: Prisma.PrismaClientKnownRequestError): string =>
  JSON.stringify(error.meta ?? {});

type AccountRow = Prisma.MarketplaceAccountGetPayload<object>;

function toAccount(row: AccountRow): MarketplaceAccount {
  return MarketplaceAccount.restore({
    id: row.id,
    code: row.code,
    name: row.name,
    provider: row.provider as MarketplaceProvider,
    isActive: row.isActive,
    stockBufferUnits: row.stockBufferUnits,
    priceListId: row.priceListId,
    settlementDays: row.settlementDays,
    orderCursor: row.orderCursor,
    lastOrderSyncAt: row.lastOrderSyncAt,
    lastOfferSyncAt: row.lastOfferSyncAt,
    version: row.version,
  });
}

@Injectable()
export class PrismaMarketplaceAccounts implements MarketplaceAccountRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<MarketplaceAccount | null> {
    const row = await this.prisma.marketplaceAccount.findUnique({ where: { id } });
    return row === null ? null : toAccount(row);
  }

  async listActive(): Promise<MarketplaceAccount[]> {
    const rows = await this.prisma.marketplaceAccount.findMany({
      where: { isActive: true },
      orderBy: { code: 'asc' },
    });
    return rows.map(toAccount);
  }

  async create(account: MarketplaceAccount): Promise<boolean> {
    const s = account.snapshot();
    try {
      await this.prisma.marketplaceAccount.create({
        data: {
          id: s.id,
          code: s.code,
          name: s.name,
          provider: s.provider,
          isActive: s.isActive,
          stockBufferUnits: s.stockBufferUnits,
          priceListId: s.priceListId,
          settlementDays: s.settlementDays,
          version: s.version,
        },
      });
      return true;
    } catch (error) {
      if (isUnique(error)) return false;
      throw error;
    }
  }

  async save(account: MarketplaceAccount, expectedVersion: number): Promise<void> {
    const s = account.snapshot();
    const updated = await this.prisma.marketplaceAccount.updateMany({
      where: { id: s.id, version: expectedVersion },
      data: {
        name: s.name,
        isActive: s.isActive,
        stockBufferUnits: s.stockBufferUnits,
        priceListId: s.priceListId,
        settlementDays: s.settlementDays,
        version: s.version,
      },
    });
    if (updated.count !== 1) throw new ConcurrencyConflictError('MarketplaceAccount', s.id);
    // Cambió el colchón o la lista: toda la oferta de la cuenta se recalcula en la próxima corrida.
    await this.prisma.marketplaceListing.updateMany({
      where: { accountId: s.id, syncStatus: 'synced' },
      data: { syncStatus: 'pending', nextSyncAt: new Date() },
    });
  }

  async priceListUsable(priceListId: string): Promise<boolean> {
    const list = await this.prisma.priceList.findUnique({
      where: { id: priceListId },
      select: { isActive: true, pricesIncludeTax: true },
    });
    return list !== null && list.isActive && list.pricesIncludeTax;
  }

  async recordOrderSync(accountId: string, cursor: string | null, at: Date): Promise<void> {
    await this.prisma.marketplaceAccount.update({
      where: { id: accountId },
      data: { orderCursor: cursor, lastOrderSyncAt: at },
    });
  }

  async recordOfferSync(accountId: string, at: Date): Promise<void> {
    await this.prisma.marketplaceAccount.update({ where: { id: accountId }, data: { lastOfferSyncAt: at } });
  }
}

type ListingRow = Prisma.MarketplaceListingGetPayload<object>;

export function toListing(row: ListingRow): ListingRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    variantId: row.variantId,
    externalSku: row.externalSku,
    externalListingId: row.externalListingId,
    status: row.status as ListingStatus,
    publishedStock: row.publishedStock,
    publishedPriceCents: row.publishedPriceCents === null ? null : Number(row.publishedPriceCents),
    publishedAt: row.publishedAt,
    syncStatus: row.syncStatus as SyncStatus,
    syncAttempts: row.syncAttempts,
    nextSyncAt: row.nextSyncAt,
    lastError: row.lastError,
    version: row.version,
  };
}

@Injectable()
export class PrismaListings implements ListingRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ListingRecord | null> {
    const row = await this.prisma.marketplaceListing.findUnique({ where: { id } });
    return row === null ? null : toListing(row);
  }

  async variantSku(variantId: string): Promise<string | null> {
    const variant = await this.prisma.variant.findUnique({
      where: { id: variantId },
      select: { sku: true, status: true },
    });
    return variant === null || variant.status === 'archived' ? null : variant.sku;
  }

  async create(listing: ListingRecord): Promise<ListingCreateOutcome> {
    try {
      await this.prisma.marketplaceListing.create({
        data: {
          id: listing.id,
          accountId: listing.accountId,
          variantId: listing.variantId,
          externalSku: listing.externalSku,
          externalListingId: listing.externalListingId,
          status: listing.status,
          syncStatus: listing.syncStatus,
          nextSyncAt: listing.nextSyncAt,
        },
      });
      return 'created';
    } catch (error) {
      if (isUnique(error)) {
        return uniqueTarget(error as Prisma.PrismaClientKnownRequestError).includes('external_sku')
          ? 'sku_taken'
          : 'variant_taken';
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003')
        return 'variant_not_found';
      throw error;
    }
  }

  async update(
    id: string,
    expectedVersion: number,
    changes: { status: ListingStatus; externalSku: string; externalListingId: string | null },
    now: Date,
  ): Promise<'updated' | 'version_mismatch' | 'sku_taken'> {
    try {
      const updated = await this.prisma.marketplaceListing.updateMany({
        where: { id, version: expectedVersion },
        data: {
          ...changes,
          syncStatus: 'pending',
          syncAttempts: 0,
          nextSyncAt: now,
          lastError: null,
          version: { increment: 1 },
        },
      });
      return updated.count === 1 ? 'updated' : 'version_mismatch';
    } catch (error) {
      if (isUnique(error)) return 'sku_taken';
      throw error;
    }
  }

  async withFacts(account: MarketplaceAccount, now: Date, limit: number): Promise<ListingWithFacts[]> {
    const s = account.snapshot();
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        online: Prisma.Decimal | null;
        sellable: boolean;
        price_cents: bigint | null;
      }[]
    >`
      SELECT l.id,
             COALESCE(ss.online_available - ss.network_reserved, 0) AS online,
             (v.status = 'active' AND v.is_sellable) AS sellable,
             COALESCE(
               (SELECT e.price_cents FROM price_list_entries e JOIN price_lists pl ON pl.id = e.price_list_id
                 WHERE e.variant_id = l.variant_id AND e.price_list_id = ${s.priceListId}::uuid
                   AND pl.is_active AND pl.prices_include_tax AND e.min_quantity <= 1
                   AND (e.valid_from IS NULL OR e.valid_from <= ${now}) AND (e.valid_to IS NULL OR e.valid_to > ${now})
                 ORDER BY e.min_quantity DESC, e.valid_from DESC NULLS LAST LIMIT 1),
               (SELECT e.price_cents FROM price_list_entries e JOIN price_lists pl ON pl.id = e.price_list_id
                 WHERE e.variant_id = l.variant_id AND pl.is_default AND e.min_quantity <= 1
                   AND (e.valid_from IS NULL OR e.valid_from <= ${now}) AND (e.valid_to IS NULL OR e.valid_to > ${now})
                 ORDER BY e.min_quantity DESC, e.valid_from DESC NULLS LAST LIMIT 1)
             ) AS price_cents
        FROM marketplace_listings l
        JOIN variants v ON v.id = l.variant_id
        LEFT JOIN stock_summaries ss ON ss.variant_id = l.variant_id
       WHERE l.account_id = ${s.id}::uuid
       ORDER BY l.next_sync_at, l.id
       LIMIT ${limit}`;
    if (rows.length === 0) return [];
    const listings = new Map(
      (
        await this.prisma.marketplaceListing.findMany({ where: { id: { in: rows.map((row) => row.id) } } })
      ).map((row) => [row.id, toListing(row)]),
    );
    return rows.flatMap((row) => {
      const listing = listings.get(row.id);
      return listing === undefined
        ? []
        : [
            {
              listing,
              facts: {
                onlineAvailable: row.online === null ? 0 : Number(row.online),
                sellable: row.sellable,
                priceCents: row.price_cents === null ? null : Number(row.price_cents),
              },
            },
          ];
    });
  }

  async recordPushed(
    id: string,
    offer: { stock: number; priceCents: number },
    externalListingId: string | null,
    now: Date,
  ): Promise<void> {
    await this.prisma.marketplaceListing.update({
      where: { id },
      data: {
        publishedStock: offer.stock,
        publishedPriceCents: BigInt(offer.priceCents),
        publishedAt: now,
        externalListingId,
        syncStatus: 'synced',
        syncAttempts: 0,
        nextSyncAt: now,
        lastError: null,
      },
    });
  }

  async recordFailed(id: string, error: string, now: Date): Promise<void> {
    const row = await this.prisma.marketplaceListing.findUnique({
      where: { id },
      select: { syncAttempts: true },
    });
    const attempts = (row?.syncAttempts ?? 0) + 1;
    await this.prisma.marketplaceListing.update({
      where: { id },
      data: {
        syncStatus: 'failed',
        syncAttempts: attempts,
        nextSyncAt: new Date(now.getTime() + retryDelayMs(attempts)),
        lastError: error.slice(0, 300),
      },
    });
  }

  async matchSkus(accountId: string, externalSkus: readonly string[]): Promise<Map<string, LineMatch>> {
    const rows = await this.prisma.marketplaceListing.findMany({
      where: { accountId, externalSku: { in: [...new Set(externalSkus)] } },
      select: {
        externalSku: true,
        variant: { select: { id: true, sku: true, name: true, taxCategory: true } },
      },
    });
    return new Map(
      rows.map((row) => [
        row.externalSku,
        {
          variantId: row.variant.id,
          sku: row.variant.sku,
          name: row.variant.name,
          taxCategory: row.variant.taxCategory as TaxCategory,
        },
      ]),
    );
  }
}

type OrderRow = Prisma.MarketplaceOrderGetPayload<object>;

export function toOrder(row: OrderRow): MarketplaceOrderRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    externalOrderId: row.externalOrderId,
    source: row.source as MarketplaceOrderSource,
    status: row.status as MarketplaceOrderStatus,
    payload: row.payload,
    placedAt: row.placedAt,
    totalCents: Number(row.totalCents),
    salesOrderId: row.salesOrderId,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    lastError: row.lastError,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    shipmentReportedAt: row.shipmentReportedAt,
  };
}

@Injectable()
export class PrismaMarketplaceOrders implements MarketplaceOrderRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<MarketplaceOrderRecord | null> {
    const row = await this.prisma.marketplaceOrder.findUnique({ where: { id } });
    return row === null ? null : toOrder(row);
  }

  async findByExternal(accountId: string, externalOrderId: string): Promise<MarketplaceOrderRecord | null> {
    const row = await this.prisma.marketplaceOrder.findUnique({
      where: { accountId_externalOrderId: { accountId, externalOrderId } },
    });
    return row === null ? null : toOrder(row);
  }

  async insert(order: MarketplaceOrderRecord, createdByUserId: string | null): Promise<boolean> {
    try {
      await this.prisma.marketplaceOrder.create({
        data: {
          id: order.id,
          accountId: order.accountId,
          externalOrderId: order.externalOrderId,
          source: order.source,
          status: order.status,
          payload: order.payload as Prisma.InputJsonValue,
          placedAt: order.placedAt,
          totalCents: BigInt(order.totalCents),
          nextAttemptAt: order.nextAttemptAt,
          createdByUserId,
        },
      });
      return true;
    } catch (error) {
      if (isUnique(error)) return false;
      throw error;
    }
  }

  async due(now: Date, limit: number): Promise<MarketplaceOrderRecord[]> {
    const rows = await this.prisma.marketplaceOrder.findMany({
      where: {
        attempts: { lt: ORDER_LIMITS.maxAttempts },
        nextAttemptAt: { lte: now },
        OR: [{ status: { in: ['received', 'failed'] } }, { status: 'imported', cancelReason: { not: null } }],
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: limit,
    });
    return rows.map(toOrder);
  }

  async nextSalesOrderNumber(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<
      { n: bigint }[]
    >`SELECT nextval('marketplace_sales_order_number_seq') AS n`;
    return Number((row as { n: bigint }).n);
  }

  async markImported(id: string, salesOrderId: string): Promise<void> {
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { status: 'imported', salesOrderId, lastError: null, version: { increment: 1 } },
    });
  }

  async markFailed(id: string, error: string, nextAttemptAt: Date, keepStatus: boolean): Promise<void> {
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: {
        ...(keepStatus ? {} : { status: 'failed' }),
        lastError: error.slice(0, 300),
        attempts: { increment: 1 },
        nextAttemptAt,
        version: { increment: 1 },
      },
    });
  }

  async linkSalesOrder(id: string, salesOrderId: string): Promise<void> {
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { salesOrderId, version: { increment: 1 } },
    });
  }

  async requestCancel(id: string, reason: string, now: Date): Promise<void> {
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: {
        cancelReason: reason.slice(0, 250),
        attempts: 0,
        nextAttemptAt: now,
        version: { increment: 1 },
      },
    });
  }

  async markCancelled(id: string, reason: string, at: Date): Promise<void> {
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: {
        status: 'cancelled',
        cancelReason: reason.slice(0, 250),
        cancelledAt: at,
        lastError: null,
        version: { increment: 1 },
      },
    });
  }

  async resetAttempts(id: string, now: Date): Promise<void> {
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { attempts: 0, nextAttemptAt: now, version: { increment: 1 } },
    });
  }

  async shipmentsToReport(limit: number): Promise<ShipmentToReport[]> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        external_order_id: string;
        code: string;
        provider: string;
        carrier_name: string | null;
        tracking_number: string | null;
        tracking_url: string | null;
        dispatched_at: Date;
      }[]
    >`
      SELECT mo.id, mo.external_order_id, a.code, a.provider, c.name AS carrier_name,
             sh.tracking_number, sh.tracking_url, sh.dispatched_at
        FROM marketplace_orders mo
        JOIN marketplace_accounts a ON a.id = mo.account_id
        JOIN LATERAL (
          SELECT s.carrier_id, s.tracking_number, s.tracking_url, s.dispatched_at
            FROM shipments s
           WHERE s.sales_order_id = mo.sales_order_id AND s.dispatched_at IS NOT NULL
             AND s.status <> 'cancelled'
           ORDER BY s.dispatched_at, s.id LIMIT 1
        ) sh ON true
        LEFT JOIN carriers c ON c.id = sh.carrier_id
       WHERE mo.status = 'imported' AND mo.shipment_reported_at IS NULL AND a.is_active
       ORDER BY sh.dispatched_at
       LIMIT ${limit}`;
    return rows.map((row) => ({
      marketplaceOrderId: row.id,
      account: { code: row.code, provider: row.provider as MarketplaceProvider },
      notice: {
        externalOrderId: row.external_order_id,
        carrierName: row.carrier_name,
        trackingNumber: row.tracking_number,
        trackingUrl: row.tracking_url,
        dispatchedAt: row.dispatched_at,
      },
    }));
  }

  async markShipmentReported(id: string, at: Date): Promise<void> {
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { shipmentReportedAt: at, version: { increment: 1 } },
    });
  }
}

/** Tasa del IGV vigente (`settings`) y nombres del Ubigeo. */
@Injectable()
export class PrismaMarketplaceReferenceData implements MarketplaceReferenceData {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queryBus: QueryBus,
  ) {}

  async igvRateBasisPoints(on: IsoDate): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', 'igv_rate', on),
    );
    return setting.ok && setting.value.decimalValue !== null
      ? rateToBasisPoints(setting.value.decimalValue)
      : null;
  }

  async ubigeo(code: string): Promise<UbigeoNames | null> {
    const row = await this.prisma.ubigeo.findUnique({
      where: { code },
      select: { department: true, province: true, district: true, isActive: true },
    });
    return row === null || !row.isActive
      ? null
      : { department: row.department, province: row.province, district: row.district };
  }
}

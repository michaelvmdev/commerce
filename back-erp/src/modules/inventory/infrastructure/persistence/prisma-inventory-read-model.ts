import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type DocumentDetail,
  type DocumentFilter,
  type DocumentSummary,
  type InventoryReadModel,
  type MovementFilter,
  type MovementRow,
  type Page,
  type ReservationFilter,
  type ReservationView,
  type StockDetail,
  type StockFilter,
  type StockRow,
  type WarehouseView,
} from '../../application/queries';
import { onlineStockStatus, sellableOnline } from '../../domain/availability';
import { type InventoryDocumentType } from '../../domain/inventory-document';
import { solesToCents } from './stock-summaries';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (value: Prisma.Decimal | bigint | number | null | undefined): number => Number(value ?? 0);

const movementInclude = {
  document: { select: { number: true, type: true } },
  variant: { select: { sku: true } },
  warehouse: { select: { code: true } },
  location: { select: { code: true } },
} satisfies Prisma.StockMovementInclude;
type MovementRecord = Prisma.StockMovementGetPayload<{ include: typeof movementInclude }>;

const toMovement = (row: MovementRecord): MovementRow => ({
  id: row.id,
  occurredAt: row.occurredAt,
  documentId: row.documentId,
  documentNumber: row.document.number,
  documentType: row.document.type,
  variantId: row.variantId,
  sku: row.variant.sku,
  warehouseCode: row.warehouse.code,
  locationCode: row.location.code,
  direction: row.direction,
  quantity: num(row.quantity),
  fromStatus: row.fromStatus,
  toStatus: row.toStatus,
  unitCostCents: solesToCents(row.unitCost) ?? 0,
  totalCostCents: num(row.totalCostCents),
  balanceQuantityAfter: row.balanceQuantityAfter === null ? null : num(row.balanceQuantityAfter),
  averageCostAfterCents: solesToCents(row.averageCostAfter),
  sunatOperationType: row.sunatOperationType,
});

const reservationInclude = {
  variant: { select: { sku: true } },
  warehouse: { select: { code: true } },
} satisfies Prisma.StockReservationInclude;
type ReservationRecord = Prisma.StockReservationGetPayload<{ include: typeof reservationInclude }>;

const toReservation = (row: ReservationRecord): ReservationView => ({
  id: row.id,
  channel: row.channel,
  orderId: row.externalOrderId,
  orderLineId: row.externalOrderLineId,
  variantId: row.variantId,
  sku: row.variant.sku,
  quantity: num(row.quantity),
  status: row.status,
  warehouseCode: row.warehouse?.code ?? null,
  expiresAt: row.expiresAt,
  confirmedAt: row.confirmedAt,
  releasedAt: row.releasedAt,
  releaseReason: row.releaseReason,
  createdAt: row.createdAt,
});

const documentSummaryInclude = {
  warehouse: { select: { code: true } },
  lines: { select: { quantity: true } },
} satisfies Prisma.InventoryDocumentInclude;
type DocumentRecord = Prisma.InventoryDocumentGetPayload<{ include: typeof documentSummaryInclude }>;

@Injectable()
export class PrismaInventoryReadModel implements InventoryReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async warehouses(): Promise<WarehouseView[]> {
    const rows = await this.prisma.warehouse.findMany({
      orderBy: [{ priority: 'desc' }, { code: 'asc' }],
      include: { locations: { orderBy: [{ isDefault: 'desc' }, { code: 'asc' }] } },
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      kind: row.kind,
      ubigeoCode: row.ubigeoCode,
      address: row.address,
      sellsOnline: row.sellsOnline,
      onlineBufferUnits: row.onlineBufferUnits,
      priority: row.priority,
      isActive: row.isActive,
      locations: row.locations.map((location) => ({
        id: location.id,
        code: location.code,
        name: location.name,
        kind: location.kind,
        isDefault: location.isDefault,
        isActive: location.isActive,
      })),
    }));
  }

  async stock(filter: StockFilter): Promise<Page<StockRow>> {
    // Los ids de los filtros llegan validados por el DTO (`@IsUUID`).
    const text = filter.text?.trim() ?? '';
    const warehouseId = filter.warehouseId ?? undefined;
    const where: Prisma.VariantWhereInput = {
      status: { not: 'archived' },
      ...(text.length > 0
        ? {
            OR: [
              { sku: { contains: text, mode: 'insensitive' } },
              { name: { contains: text, mode: 'insensitive' } },
              { product: { name: { contains: text, mode: 'insensitive' } } },
            ],
          }
        : {}),
      ...(filter.onlyInStock
        ? {
            warehouseStocks: {
              some: { onHand: { gt: 0 }, warehouseId },
            },
          }
        : {}),
    };
    const [total, variants] = await this.prisma.$transaction([
      this.prisma.variant.count({ where }),
      this.prisma.variant.findMany({
        where,
        orderBy: { sku: 'asc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          product: { select: { id: true, name: true } },
          warehouseStocks: { where: { warehouseId } },
          stockSummary: true,
          valuation: true,
        },
      }),
    ]);
    return {
      items: variants.map((variant) => {
        const totals = variant.warehouseStocks.reduce(
          (sum, ws) => ({
            onHand: sum.onHand + num(ws.onHand),
            blocked: sum.blocked + num(ws.blocked),
            reserved: sum.reserved + num(ws.reserved),
          }),
          { onHand: 0, blocked: 0, reserved: 0 },
        );
        const online = num(variant.stockSummary?.onlineAvailable);
        const network = num(variant.stockSummary?.networkReserved);
        const sellable = sellableOnline(online, network);
        const quantity = num(variant.valuation?.quantity);
        const value = num(variant.valuation?.totalValueCents);
        return {
          variantId: variant.id,
          sku: variant.sku,
          name: variant.name,
          productId: variant.product.id,
          productName: variant.product.name,
          ...totals,
          networkReserved: network,
          sellable,
          status: onlineStockStatus(sellable),
          averageUnitCostCents: quantity === 0 ? null : value / quantity,
          valueCents: value,
        };
      }),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async stockOf(variantId: string): Promise<StockDetail | null> {
    if (!UUID.test(variantId)) return null;
    const variant = await this.prisma.variant.findUnique({
      where: { id: variantId },
      include: {
        product: { select: { name: true } },
        stockSummary: true,
        valuation: true,
        warehouseStocks: { include: { warehouse: { select: { code: true, name: true } } } },
        stockBalances: {
          where: { quantity: { gt: 0 } },
          include: { warehouse: { select: { code: true } }, location: { select: { code: true } } },
        },
        reservations: {
          where: { status: { in: ['soft', 'confirmed', 'allocated'] } },
          orderBy: { createdAt: 'asc' },
          include: reservationInclude,
        },
      },
    });
    if (variant === null) return null;
    const online = num(variant.stockSummary?.onlineAvailable);
    const network = num(variant.stockSummary?.networkReserved);
    const sellable = sellableOnline(online, network);
    const quantity = num(variant.valuation?.quantity);
    const value = num(variant.valuation?.totalValueCents);
    return {
      variantId: variant.id,
      sku: variant.sku,
      name: variant.name,
      productName: variant.product.name,
      valuation: {
        quantity,
        valueCents: value,
        averageUnitCostCents: quantity === 0 ? null : value / quantity,
      },
      online: {
        available: online,
        networkReserved: network,
        sellable,
        status: onlineStockStatus(sellable),
        version: num(variant.stockSummary?.version),
      },
      warehouses: variant.warehouseStocks
        .map((ws) => ({
          warehouseId: ws.warehouseId,
          code: ws.warehouse.code,
          name: ws.warehouse.name,
          onHand: num(ws.onHand),
          blocked: num(ws.blocked),
          reserved: num(ws.reserved),
          available: num(ws.onHand) - num(ws.blocked) - num(ws.reserved),
        }))
        .sort((a, b) => a.code.localeCompare(b.code)),
      balances: variant.stockBalances
        .map((balance) => ({
          warehouseCode: balance.warehouse.code,
          locationId: balance.locationId,
          locationCode: balance.location.code,
          status: balance.status,
          quantity: num(balance.quantity),
        }))
        .sort((a, b) =>
          `${a.warehouseCode}|${a.locationCode}|${a.status}`.localeCompare(
            `${b.warehouseCode}|${b.locationCode}|${b.status}`,
          ),
        ),
      reservations: variant.reservations.map(toReservation),
    };
  }

  async movements(filter: MovementFilter): Promise<Page<MovementRow>> {
    // `undefined` = sin filtro (Prisma lo omite).
    const where: Prisma.StockMovementWhereInput = {
      variantId: filter.variantId ?? undefined,
      warehouseId: filter.warehouseId ?? undefined,
      occurredAt: { gte: filter.from ?? undefined, lt: filter.to ?? undefined },
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.stockMovement.count({ where }),
      this.prisma.stockMovement.findMany({
        where,
        orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: movementInclude,
      }),
    ]);
    return { items: rows.map(toMovement), total, page: filter.page, pageSize: filter.pageSize };
  }

  async documents(filter: DocumentFilter): Promise<Page<DocumentSummary>> {
    const where: Prisma.InventoryDocumentWhereInput = {
      type: filter.type ?? undefined,
      status: filter.status ?? undefined,
      warehouseId: filter.warehouseId ?? undefined,
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.inventoryDocument.count({ where }),
      this.prisma.inventoryDocument.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: documentSummaryInclude,
      }),
    ]);
    const names = await this.names(rows.map((row) => row.createdByUserId));
    return {
      items: rows.map((row) => this.summary(row, names)),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async document(id: string): Promise<DocumentDetail | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.inventoryDocument.findUnique({
      where: { id },
      include: {
        ...documentSummaryInclude,
        lines: {
          orderBy: { id: 'asc' },
          include: { variant: { select: { sku: true, name: true } }, location: { select: { code: true } } },
        },
        movements: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: movementInclude },
      },
    });
    if (row === null) return null;
    const names = await this.names([row.createdByUserId, row.postedByUserId]);
    return {
      ...this.summary(row, names),
      version: row.version,
      postedBy: row.postedByUserId === null ? null : (names.get(row.postedByUserId) ?? null),
      cancelReason: row.cancelReason,
      lines: row.lines.map((line) => ({
        id: line.id,
        variantId: line.variantId,
        sku: line.variant.sku,
        name: line.variant.name,
        locationCode: line.location?.code ?? null,
        direction: line.direction ?? (line.toStatus !== null ? 'in' : 'out'),
        quantity: num(line.quantity),
        fromStatus: line.fromStatus,
        toStatus: line.toStatus,
        unitCostCents: solesToCents(line.unitCost),
        valueCents: line.valueCents === null ? null : Number(line.valueCents),
      })),
      movements: row.movements.map(toMovement),
    };
  }

  async reservations(filter: ReservationFilter): Promise<Page<ReservationView>> {
    const where: Prisma.StockReservationWhereInput = {
      status: filter.status ?? undefined,
      externalOrderId: filter.orderId ?? undefined,
      variantId: filter.variantId ?? undefined,
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.stockReservation.count({ where }),
      this.prisma.stockReservation.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: reservationInclude,
      }),
    ]);
    return { items: rows.map(toReservation), total, page: filter.page, pageSize: filter.pageSize };
  }

  private async names(ids: readonly (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: wanted } },
      select: { id: true, fullName: true },
    });
    return new Map(users.map((user) => [user.id, user.fullName]));
  }

  private summary(row: DocumentRecord, names: ReadonlyMap<string, string>): DocumentSummary {
    return {
      id: row.id,
      number: row.number,
      type: row.type as InventoryDocumentType,
      status: row.status === 'draft' ? 'pending_approval' : row.status,
      warehouseId: row.warehouseId ?? '',
      warehouseCode: row.warehouse?.code ?? '—',
      reference: row.reference,
      notes: row.notes,
      occurredAt: row.occurredAt,
      createdBy: row.createdByUserId === null ? null : (names.get(row.createdByUserId) ?? null),
      lineCount: row.lines.length,
      units: row.lines.reduce((sum, line) => sum + num(line.quantity), 0),
      approvalRequestId: row.approvalRequestId,
      postedAt: row.postedAt,
      cancelledAt: row.cancelledAt,
    };
  }
}

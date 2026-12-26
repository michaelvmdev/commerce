import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type CustomsReadModel,
  type FileFilter,
  type FileRow,
  type FileView,
  type LiquidationView,
  type Page,
} from '../../application/ports';
import { dutiesOf } from '../../domain/customs-declaration';
import { type ImportFileStatus, ORDER_STATUSES_CLOSED } from '../../domain/import-file';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isoDate = (value: Date | null): string | null =>
  value === null ? null : value.toISOString().slice(0, 10);

const ROW_INCLUDE = {
  supplier: { select: { id: true, legalName: true } },
  warehouse: { select: { id: true, code: true } },
  costs: { select: { amountPenCents: true, liquidationId: true } },
  _count: { select: { orders: true } },
} as const;
type RowRecord = Prisma.ImportFileGetPayload<{ include: typeof ROW_INCLUDE }>;

function costTotals(costs: readonly { amountPenCents: bigint; liquidationId: string | null }[]) {
  let pending = 0;
  let liquidated = 0;
  for (const cost of costs) {
    if (cost.liquidationId === null) pending += Number(cost.amountPenCents);
    else liquidated += Number(cost.amountPenCents);
  }
  return { pendingCostsCents: pending, liquidatedCents: liquidated };
}

function rowOf(row: RowRecord): FileRow {
  return {
    id: row.id,
    number: row.number,
    supplier: row.supplier,
    warehouse: row.warehouse,
    incoterm: row.incoterm,
    transportMode: row.transportMode,
    transportDocument: row.transportDocument,
    expectedArrival: isoDate(row.expectedArrival),
    status: row.status as ImportFileStatus,
    orders: row._count.orders,
    ...costTotals(row.costs),
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class PrismaCustomsReadModel implements CustomsReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async files(filter: FileFilter): Promise<Page<FileRow>> {
    const q = filter.q?.trim();
    const where: Prisma.ImportFileWhereInput = {
      status: filter.status ?? undefined,
      supplierId: filter.supplierId !== null && UUID.test(filter.supplierId) ? filter.supplierId : undefined,
      OR:
        q === undefined || q.length === 0
          ? undefined
          : [
              { number: { contains: q, mode: 'insensitive' } },
              { transportDocument: { contains: q, mode: 'insensitive' } },
              { supplier: { legalName: { contains: q, mode: 'insensitive' } } },
              { declarations: { some: { number: { contains: q } } } },
              { orders: { some: { purchaseOrder: { number: { contains: q, mode: 'insensitive' } } } } },
            ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.importFile.findMany({
        where,
        include: ROW_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.importFile.count({ where }),
    ]);
    return { items: rows.map(rowOf), total };
  }

  async file(id: string): Promise<FileView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.importFile.findUnique({
      where: { id },
      include: {
        ...ROW_INCLUDE,
        orders: {
          select: {
            purchaseOrder: {
              select: {
                id: true,
                number: true,
                status: true,
                currency: true,
                totalCents: true,
                incoterm: true,
              },
            },
          },
        },
        declarations: {
          include: { customsAgent: { select: { legalName: true } } },
          orderBy: [{ declaredOn: 'asc' }, { number: 'asc' }],
        },
        costs: {
          include: {
            supplierInvoice: { select: { id: true, series: true, number: true } },
            customsDeclaration: { select: { id: true, number: true } },
            liquidation: { select: { id: true, number: true } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        liquidations: { orderBy: { sequence: 'asc' } },
      },
    });
    if (row === null) return null;
    const reconciled = new Set(
      (
        await this.prisma.bankReconciliation.findMany({
          where: {
            matchType: 'customs_declaration',
            matchedEntityId: { in: row.declarations.map((d) => d.id) },
          },
          select: { matchedEntityId: true },
        })
      ).map((item) => item.matchedEntityId),
    );
    const orders = row.orders.map((item) => item.purchaseOrder);
    return {
      id: row.id,
      number: row.number,
      supplier: row.supplier,
      warehouse: row.warehouse,
      incoterm: row.incoterm,
      transportMode: row.transportMode,
      transportDocument: row.transportDocument,
      expectedArrival: isoDate(row.expectedArrival),
      status: row.status as ImportFileStatus,
      ...costTotals(row.costs),
      createdAt: row.createdAt.toISOString(),
      originCountry: row.originCountry,
      notes: row.notes,
      cancelReason: row.cancelReason,
      version: row.version,
      ordersClosed: orders.length > 0 && orders.every((order) => ORDER_STATUSES_CLOSED.has(order.status)),
      orders: orders.map((order) => ({
        id: order.id,
        number: order.number,
        status: order.status,
        currency: order.currency,
        totalCents: Number(order.totalCents),
        incoterm: order.incoterm,
      })),
      declarations: row.declarations.map((d) => ({
        id: d.id,
        number: d.number,
        declaredOn: isoDate(d.declaredOn) ?? '',
        customsAgent: d.customsAgent?.legalName ?? null,
        exchangeRate: d.exchangeRate.toFixed(6),
        cifUsdCents: Number(d.fobUsdCents + d.freightUsdCents + d.insuranceUsdCents),
        dutiesCents: dutiesOf({
          adValoremCents: Number(d.adValoremCents),
          iscCents: Number(d.iscCents),
          feesCents: Number(d.feesCents),
          otherCents: Number(d.otherCents),
        }),
        igvCents: Number(d.igvCents),
        ipmCents: Number(d.ipmCents),
        perceptionCents: Number(d.perceptionCents),
        totalCents: Number(d.totalCents),
        status: d.status,
        paidOn: isoDate(d.paidOn),
        operationNumber: d.operationNumber,
        reconciled: reconciled.has(d.id),
        version: d.version,
      })),
      costs: row.costs.map((cost) => ({
        id: cost.id,
        concept: cost.concept,
        description: cost.description,
        source:
          cost.supplierInvoice !== null
            ? {
                type: 'supplier_invoice' as const,
                id: cost.supplierInvoice.id,
                number: `${cost.supplierInvoice.series}-${cost.supplierInvoice.number}`,
              }
            : {
                type: 'customs_declaration' as const,
                id: cost.customsDeclaration?.id ?? '',
                number: cost.customsDeclaration?.number ?? '',
              },
        currency: cost.currency,
        amountCents: Number(cost.amountCents),
        exchangeRate: cost.exchangeRate?.toFixed(6) ?? null,
        amountPenCents: Number(cost.amountPenCents),
        basis: cost.basis,
        liquidation: cost.liquidation,
      })),
      liquidations: row.liquidations.map((liquidation) => ({
        id: liquidation.id,
        number: liquidation.number,
        sequence: liquidation.sequence,
        totalCents: Number(liquidation.totalCents),
        inventoryCents: Number(liquidation.inventoryCents),
        costOfSalesCents: Number(liquidation.costOfSalesCents),
        createdAt: liquidation.createdAt.toISOString(),
      })),
    };
  }

  async liquidation(id: string): Promise<LiquidationView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.importLiquidation.findUnique({
      where: { id },
      include: {
        importFile: { select: { id: true, number: true } },
        inventoryDocument: { select: { id: true, number: true } },
        lines: { include: { variant: { select: { sku: true, name: true } } } },
      },
    });
    if (row === null) return null;
    const creator = await this.prisma.user.findUnique({
      where: { id: row.createdByUserId },
      select: { fullName: true },
    });
    return {
      id: row.id,
      number: row.number,
      sequence: row.sequence,
      importFile: row.importFile,
      inventoryDocument: row.inventoryDocument,
      totalCents: Number(row.totalCents),
      inventoryCents: Number(row.inventoryCents),
      costOfSalesCents: Number(row.costOfSalesCents),
      createdBy: creator?.fullName ?? null,
      createdAt: row.createdAt.toISOString(),
      lines: row.lines
        .map((line) => ({
          variantId: line.variantId,
          sku: line.variant.sku,
          name: line.variant.name,
          quantity: line.quantity,
          valueCents: Number(line.valueCents),
          weightGrams: line.weightGrams === null ? null : Number(line.weightGrams),
          allocatedCents: Number(line.allocatedCents),
          inventoryCents: Number(line.inventoryCents),
          costOfSalesCents: Number(line.costOfSalesCents),
          unitAddedCents: Number(line.allocatedCents) / line.quantity,
          allocations: line.allocations as { costId: string; cents: number }[],
        }))
        .sort((a, b) => a.sku.localeCompare(b.sku)),
    };
  }
}

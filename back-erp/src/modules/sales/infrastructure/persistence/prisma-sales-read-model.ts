import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { solesToCents } from '../../../inventory/infrastructure/persistence/stock-summaries';
import {
  type Page,
  type SalesOrderDetail,
  type SalesOrderFilter,
  type SalesOrderRow,
  type SalesReadModel,
} from '../../application/queries';
import { type SalesOrderStatus } from '../../domain/sales-order';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class PrismaSalesReadModel implements SalesReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async orders(filter: SalesOrderFilter): Promise<Page<SalesOrderRow>> {
    const text = filter.text?.trim() ?? '';
    const where: Prisma.SalesOrderWhereInput = {
      status: filter.status ?? undefined,
      OR:
        text.length === 0
          ? undefined
          : [
              { number: { contains: text, mode: 'insensitive' } },
              { customer: { name: { contains: text, mode: 'insensitive' } } },
              { customer: { documentNumber: text } },
            ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.salesOrder.count({ where }),
      this.prisma.salesOrder.findMany({
        where,
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          customer: { select: { name: true } },
          lines: {
            select: {
              quantity: true,
              quantityShipped: true,
              reservations: {
                where: { status: { in: ['allocated', 'consumed'] } },
                select: { id: true },
              },
            },
          },
        },
      }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        number: row.number,
        channel: row.channel,
        status: row.status as SalesOrderStatus,
        customerName: row.customer?.name ?? null,
        invoiceKind: row.invoiceKind,
        totalCents: Number(row.totalCents),
        currency: row.currency,
        lines: row.lines.length,
        pendingAllocation:
          row.status === 'cancelled'
            ? 0
            : row.lines.filter(
                (line) =>
                  line.reservations.length === 0 && Number(line.quantityShipped) < Number(line.quantity),
              ).length,
        placedAt: row.placedAt,
        approvedAt: row.approvedAt,
      })),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async order(id: string): Promise<SalesOrderDetail | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.salesOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        warehouse: { select: { id: true, code: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            reservations: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { status: true, warehouse: { select: { code: true } } },
            },
          },
        },
        shipments: {
          orderBy: { createdAt: 'asc' },
          include: {
            warehouse: { select: { code: true } },
            items: { include: { salesOrderLine: { select: { sku: true } } } },
          },
        },
        invoices: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, docType: true, series: true, number: true, status: true, totalCents: true },
        },
      },
    });
    if (row === null) return null;
    return {
      id: row.id,
      number: row.number,
      channel: row.channel,
      externalReference: row.externalReference,
      status: row.status as SalesOrderStatus,
      currency: row.currency,
      customer:
        row.customer === null
          ? null
          : {
              id: row.customer.id,
              documentType: row.customer.documentType,
              documentNumber: row.customer.documentNumber,
              name: row.customer.name,
              email: row.customer.email,
              phone: row.customer.phone,
            },
      invoiceKind: row.invoiceKind,
      invoiceData: row.invoiceData,
      shipTo: row.shipToAddress,
      shipping: row.shipping,
      payment: row.payment,
      totals: {
        itemsSubtotalCents: Number(row.itemsSubtotalCents),
        discountCents: Number(row.discountCents),
        shippingCents: Number(row.shippingCents),
        taxCents: Number(row.taxCents),
        totalCents: Number(row.totalCents),
      },
      warehouse: row.warehouse,
      placedAt: row.placedAt,
      approvedAt: row.approvedAt,
      cancelledAt: row.cancelledAt,
      cancelReason: row.cancelReason,
      lines: row.lines.map((line) => {
        const [reservation] = line.reservations;
        return {
          id: line.id,
          lineNumber: line.lineNumber,
          variantId: line.variantId,
          sku: line.sku,
          description: line.description,
          quantity: Number(line.quantity),
          quantityShipped: Number(line.quantityShipped),
          unitPriceCents: Number(line.unitPriceCents),
          discountCents: Number(line.discountCents),
          totalCents: Number(line.totalCents),
          taxCategory: line.taxCategory,
          taxCents: Number(line.taxCents),
          isGift: line.isGift,
          unitCostAtSaleCents: solesToCents(line.unitCostAtSale),
          reservation:
            reservation === undefined
              ? null
              : { status: reservation.status, warehouseCode: reservation.warehouse?.code ?? null },
        };
      }),
      shipments: row.shipments.map((shipment) => ({
        id: shipment.id,
        number: shipment.number,
        status: shipment.status,
        warehouseCode: shipment.warehouse.code,
        trackingNumber: shipment.trackingNumber,
        dispatchedAt: shipment.dispatchedAt,
        inventoryDocumentId: shipment.inventoryDocumentId,
        items: shipment.items.map((item) => ({
          salesOrderLineId: item.salesOrderLineId,
          sku: item.salesOrderLine.sku,
          quantity: Number(item.quantity),
        })),
      })),
      invoices: row.invoices.map((invoice) => ({
        id: invoice.id,
        docType: invoice.docType,
        number: `${invoice.series}-${String(invoice.number).padStart(8, '0')}`,
        status: invoice.status,
        totalCents: Number(invoice.totalCents),
      })),
      version: row.version,
    };
  }
}

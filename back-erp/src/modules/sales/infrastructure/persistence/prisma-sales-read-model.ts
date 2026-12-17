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
  type ShipmentFilter,
  type ShipmentRow,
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
            carrier: { select: { code: true, name: true } },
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
        carrier: shipment.carrier,
        trackingNumber: shipment.trackingNumber,
        trackingUrl: shipment.trackingUrl,
        dispatchedAt: shipment.dispatchedAt,
        deliveredAt: shipment.deliveredAt,
        receivedBy: receivedBy(shipment.deliveryProof),
        inventoryDocumentId: shipment.inventoryDocumentId,
        version: shipment.version,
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

  async shipments(filter: ShipmentFilter): Promise<Page<ShipmentRow>> {
    const text = filter.text?.trim() ?? '';
    const where: Prisma.ShipmentWhereInput = {
      status: filter.status ?? undefined,
      OR:
        text.length === 0
          ? undefined
          : [
              { number: { contains: text, mode: 'insensitive' } },
              { trackingNumber: { contains: text, mode: 'insensitive' } },
              { salesOrder: { customer: { name: { contains: text, mode: 'insensitive' } } } },
            ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.shipment.count({ where }),
      this.prisma.shipment.findMany({
        where,
        // Los más antiguos primero: los que llevan más tiempo en camino.
        orderBy: [{ dispatchedAt: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          warehouse: { select: { code: true } },
          carrier: { select: { code: true, name: true } },
          salesOrder: {
            select: { number: true, shipToAddress: true, customer: { select: { name: true } } },
          },
        },
      }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status,
        salesOrderId: row.salesOrderId,
        salesOrderNumber: row.salesOrder.number,
        customerName: row.salesOrder.customer?.name ?? null,
        destination: destination(row.salesOrder.shipToAddress),
        warehouseCode: row.warehouse.code,
        carrier: row.carrier,
        trackingNumber: row.trackingNumber,
        trackingUrl: row.trackingUrl,
        estimatedTo: row.estimatedTo?.toISOString().slice(0, 10) ?? null,
        dispatchedAt: row.dispatchedAt,
        deliveredAt: row.deliveredAt,
        version: row.version,
      })),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }
}

function receivedBy(proof: unknown): string | null {
  const value = (proof as { receivedBy?: unknown } | null)?.receivedBy;
  return typeof value === 'string' ? value : null;
}

function destination(shipTo: unknown): string | null {
  const address = shipTo as { district?: unknown; province?: unknown } | null;
  if (typeof address?.district !== 'string') return null;
  return typeof address.province === 'string' ? `${address.district}, ${address.province}` : address.district;
}

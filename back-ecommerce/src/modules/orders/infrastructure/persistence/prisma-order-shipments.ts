import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type OrderShipmentStore } from '../../application/order-shipments';
import { type Order } from '../../domain/order';
import { type OrderShipment } from '../../domain/order-shipments';
import { PrismaOrderRepository } from './prisma-orders';

type Row = Prisma.OrderShipmentGetPayload<object>;

const isoDate = (value: Date | null): string | null => value?.toISOString().slice(0, 10) ?? null;
const date = (value: string | null): Date | null => (value === null ? null : new Date(`${value}T00:00:00Z`));

function toShipment(row: Row): OrderShipment {
  return {
    id: row.id,
    orderId: row.orderId,
    number: row.number,
    status: row.status as OrderShipment['status'],
    carrier:
      row.carrierCode === null || row.carrierName === null
        ? null
        : { code: row.carrierCode, name: row.carrierName },
    trackingNumber: row.trackingNumber,
    trackingUrl: row.trackingUrl,
    dispatchedAt: row.dispatchedAt as Date,
    deliveredAt: row.deliveredAt,
    receivedBy: row.receivedBy,
    estimatedFrom: isoDate(row.estimatedFrom),
    estimatedTo: isoDate(row.estimatedTo),
    items: row.items as unknown as OrderShipment['items'],
    version: Number(row.sourceVersion),
  };
}

@Injectable()
export class PrismaOrderShipmentStore implements OrderShipmentStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: PrismaOrderRepository,
  ) {}

  async forOrder(orderId: string): Promise<OrderShipment[]> {
    const rows = await this.prisma.orderShipment.findMany({
      where: { orderId },
      orderBy: [{ dispatchedAt: 'asc' }, { number: 'asc' }],
    });
    return rows.map(toShipment);
  }

  async save(
    shipment: OrderShipment,
    order: { readonly order: Order; readonly expectedVersion: number } | null,
  ): Promise<boolean> {
    const data = {
      number: shipment.number,
      status: shipment.status,
      carrierCode: shipment.carrier?.code ?? null,
      carrierName: shipment.carrier?.name ?? null,
      trackingNumber: shipment.trackingNumber,
      trackingUrl: shipment.trackingUrl,
      items: shipment.items as unknown as Prisma.InputJsonValue,
      estimatedFrom: date(shipment.estimatedFrom),
      estimatedTo: date(shipment.estimatedTo),
      dispatchedAt: shipment.dispatchedAt,
      deliveredAt: shipment.deliveredAt,
      receivedBy: shipment.receivedBy,
      sourceVersion: BigInt(shipment.version),
    };
    return this.prisma.$transaction(async (tx) => {
      // Solo una foto más nueva: dos entregas del mismo evento a la vez no pisan nada.
      const updated = await tx.orderShipment.updateMany({
        where: { id: shipment.id, sourceVersion: { lt: BigInt(shipment.version) } },
        data,
      });
      if (updated.count === 0) {
        const existing = await tx.orderShipment.findUnique({
          where: { id: shipment.id },
          select: { id: true },
        });
        if (existing !== null) return false;
        const inserted = await tx.orderShipment.createMany({
          data: [{ id: shipment.id, orderId: shipment.orderId, ...data }],
          skipDuplicates: true,
        });
        if (inserted.count === 0) return false;
      }
      if (order !== null) await this.orders.saveIn(tx, order.order, order.expectedVersion);
      return true;
    });
  }
}

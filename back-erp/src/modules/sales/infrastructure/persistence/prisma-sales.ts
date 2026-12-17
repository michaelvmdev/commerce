import { Inject, Injectable } from '@nestjs/common';
import {
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';
import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { InventoryDocument } from '../../../inventory/domain/inventory-document';
import { PrismaStockLedger } from '../../../inventory/infrastructure/persistence/prisma-inventory';
import { centsToSoles, solesToCents } from '../../../inventory/infrastructure/persistence/stock-summaries';
import { type DispatchedShipment, type SalesFulfillment, type StaffRef } from '../../application/ports';
import { type SalesOrderRepository } from '../../domain/repositories';
import {
  type BuyerData,
  type PaymentData,
  type SalesChannel,
  SalesOrder,
  type SalesOrderStatus,
  type ShippingChoice,
  type ShipTo,
} from '../../domain/sales-order';

type Client = Prisma.TransactionClient | PrismaService;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bigintOrNull = (value: bigint | null): number | null => (value === null ? null : Number(value));
const dateOrNull = (value: string | null): Date | null => (value === null ? null : new Date(value));

const orderInclude = {
  lines: {
    orderBy: { lineNumber: 'asc' },
    include: {
      reservations: {
        where: { status: { in: ['allocated', 'consumed'] } },
        select: { warehouseId: true },
      },
    },
  },
} satisfies Prisma.SalesOrderInclude;

type OrderRow = Prisma.SalesOrderGetPayload<{ include: typeof orderInclude }>;

function toAggregate(row: OrderRow): SalesOrder {
  // Pedidos del e-commerce: siempre con referencia, aprobación y estados de este flujo.
  return SalesOrder.restore({
    id: row.id,
    number: row.number,
    channel: row.channel as SalesChannel,
    externalReference: row.externalReference as string,
    status: row.status as SalesOrderStatus,
    currency: row.currency,
    warehouseId: row.warehouseId,
    invoiceKind: row.invoiceKind,
    buyer: row.invoiceData as unknown as BuyerData,
    shipTo: row.shipToAddress as unknown as ShipTo,
    shipping: row.shipping as unknown as ShippingChoice,
    payment: row.payment as unknown as PaymentData,
    totals: {
      itemsSubtotalCents: Number(row.itemsSubtotalCents),
      discountCents: Number(row.discountCents),
      shippingCents: Number(row.shippingCents),
      taxCents: Number(row.taxCents),
      totalCents: Number(row.totalCents),
    },
    placedAt: row.placedAt,
    approvedAt: row.approvedAt as Date,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    lines: row.lines.map((line) => ({
      id: line.id,
      lineNumber: line.lineNumber,
      externalLineId: line.externalLineId as string,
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
      referenceUnitPriceCents: bigintOrNull(line.referenceUnitPriceCents),
      unitCostAtSaleCents: solesToCents(line.unitCostAtSale),
      warehouseId: line.reservations[0]?.warehouseId ?? null,
    })),
    version: row.version,
  });
}

async function load(db: Client, where: Prisma.SalesOrderWhereUniqueInput): Promise<SalesOrder | null> {
  const row = await db.salesOrder.findUnique({ where, include: orderInclude });
  return row === null ? null : toAggregate(row);
}

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

async function writeHeader(db: Client, order: SalesOrder, expectedVersion: number): Promise<void> {
  const s = order.snapshot();
  const updated = await db.salesOrder.updateMany({
    where: { id: s.id, version: expectedVersion },
    data: {
      status: s.status,
      warehouseId: s.warehouseId,
      cancelledAt: s.cancelledAt,
      cancelReason: s.cancelReason,
      version: s.version,
    },
  });
  if (updated.count === 0) throw new ConcurrencyConflictError('SalesOrder', s.id);
}

@Injectable()
export class PrismaSalesOrderRepository implements SalesOrderRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  findById(id: string): Promise<SalesOrder | null> {
    return UUID.test(id) ? load(this.prisma, { id }) : Promise.resolve(null);
  }

  findByExternal(channel: SalesChannel, externalReference: string): Promise<SalesOrder | null> {
    return load(this.prisma, { channel_externalReference: { channel, externalReference } });
  }

  async create(order: SalesOrder): Promise<boolean> {
    const s = order.snapshot();
    const buyer = s.buyer;
    try {
      await this.prisma.$transaction(async (tx) => {
        const customer = await tx.customer.upsert({
          where: {
            documentType_documentNumber: {
              documentType: buyer.documentType,
              documentNumber: buyer.documentNumber,
            },
          },
          create: {
            id: this.ids.next(),
            kind: 'b2c',
            documentType: buyer.documentType,
            documentNumber: buyer.documentNumber,
            name: buyer.name,
            fiscalAddress: buyer.fiscalAddress,
            email: buyer.email,
            phone: buyer.phone,
            ecommerceCustomerId: buyer.ecommerceCustomerId,
          },
          // Datos de contacto más recientes; lo que no llega no borra lo que había.
          update: {
            name: buyer.name,
            email: buyer.email,
            phone: buyer.phone,
            fiscalAddress: buyer.fiscalAddress ?? undefined,
            ecommerceCustomerId: buyer.ecommerceCustomerId ?? undefined,
            version: { increment: 1 },
          },
          select: { id: true },
        });
        await tx.salesOrder.create({
          data: {
            id: s.id,
            number: s.number,
            channel: s.channel,
            externalReference: s.externalReference,
            customerId: customer.id,
            status: s.status,
            currency: s.currency,
            invoiceKind: s.invoiceKind,
            shipToAddress: json(s.shipTo),
            invoiceData: json(s.buyer),
            shipping: json(s.shipping),
            payment: json(s.payment),
            itemsSubtotalCents: BigInt(s.totals.itemsSubtotalCents),
            discountCents: BigInt(s.totals.discountCents),
            shippingCents: BigInt(s.totals.shippingCents),
            taxCents: BigInt(s.totals.taxCents),
            totalCents: BigInt(s.totals.totalCents),
            placedAt: s.placedAt,
            approvedAt: s.approvedAt,
            version: s.version,
            lines: {
              createMany: {
                data: s.lines.map((line) => ({
                  id: line.id,
                  lineNumber: line.lineNumber,
                  externalLineId: line.externalLineId,
                  variantId: line.variantId,
                  sku: line.sku,
                  description: line.description,
                  quantity: new Prisma.Decimal(line.quantity),
                  unitPriceCents: BigInt(line.unitPriceCents),
                  discountCents: BigInt(line.discountCents),
                  totalCents: BigInt(line.totalCents),
                  taxCategory: line.taxCategory,
                  taxCents: BigInt(line.taxCents),
                  isGift: line.isGift,
                  referenceUnitPriceCents:
                    line.referenceUnitPriceCents === null ? null : BigInt(line.referenceUnitPriceCents),
                })),
              },
            },
          },
        });
      });
      return true;
    } catch (error) {
      // Otro proceso creó el mismo pedido a la vez (único por canal y referencia).
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        (await this.findByExternal(s.channel, s.externalReference)) !== null
      ) {
        return false;
      }
      throw error;
    }
  }

  async save(order: SalesOrder, expectedVersion: number): Promise<void> {
    await writeHeader(this.prisma, order, expectedVersion);
  }
}

/** Corta la transacción devolviendo un error de dominio (deshace lo escrito). */
class Rollback extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

@Injectable()
export class PrismaSalesFulfillment implements SalesFulfillment {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PrismaStockLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async dispatch(input: {
    orderId: string;
    expectedVersion: number;
    warehouseId: string | null;
    trackingNumber: string | null;
    staff: StaffRef;
    now: Date;
  }): Promise<Result<DispatchedShipment, DomainError>> {
    if (!UUID.test(input.orderId)) return notFound();
    try {
      return ok(await this.prisma.$transaction((tx) => this.dispatchIn(tx, input)));
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      throw error;
    }
  }

  private async dispatchIn(
    tx: Prisma.TransactionClient,
    input: {
      orderId: string;
      expectedVersion: number;
      warehouseId: string | null;
      trackingNumber: string | null;
      staff: StaffRef;
      now: Date;
    },
  ): Promise<DispatchedShipment> {
    // 1. Pedido bloqueado (orden de bloqueos: pedido → reservas → libro de stock).
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${input.orderId}::uuid FOR UPDATE`;
    const order = await load(tx, { id: input.orderId });
    if (order === null) throw new Rollback(notFoundError());
    if (order.version !== input.expectedVersion) {
      throw new Rollback(
        DomainError.conflict('sales.version_mismatch', 'Otro usuario modificó el pedido: recárgalo', {
          version: order.version,
        }),
      );
    }
    const plan = order.planDispatch(input.warehouseId);
    if (!plan.ok) throw new Rollback(plan.error);
    const { warehouseId, lines } = plan.value;
    const s = order.snapshot();

    // 2. Reservas asignadas a ese almacén: las consume la salida.
    const lineIds = lines.map((line) => line.id);
    const reservations = await tx.$queryRaw<
      { id: string; variant_id: string; quantity: Prisma.Decimal; sales_order_line_id: string }[]
    >`
      SELECT id, variant_id, quantity, sales_order_line_id FROM stock_reservations
      WHERE sales_order_line_id = ANY(${lineIds}::uuid[]) AND status = 'allocated'
        AND warehouse_id = ${warehouseId}::uuid
      ORDER BY id FOR UPDATE`;
    const byLine = new Map(reservations.map((row) => [row.sales_order_line_id, row]));
    if (lines.some((line) => Number(byLine.get(line.id)?.quantity ?? -1) !== line.quantity)) {
      throw new Rollback(
        DomainError.conflict('sales.allocation_changed', 'La asignación de stock cambió: recarga el pedido'),
      );
    }
    const location = await tx.location.findFirst({
      where: { warehouseId, isDefault: true, isActive: true },
      select: { id: true },
    });
    if (location === null) {
      throw new Rollback(
        DomainError.businessRule('sales.no_default_location', 'El almacén no tiene ubicación por defecto'),
      );
    }

    // 3. Salida por venta (SUNAT 01): una línea por SKU, al costo promedio.
    const previous = await tx.shipment.count({ where: { salesOrderId: s.id } });
    const shipmentNumber = `${s.number}-${previous + 1}`;
    const quantities = new Map<string, number>();
    for (const line of lines)
      quantities.set(line.variantId, (quantities.get(line.variantId) ?? 0) + line.quantity);
    const variants = [...quantities.keys()].sort();
    const [sequence] = (await tx.$queryRaw<
      { value: bigint }[]
    >`SELECT nextval('inventory_document_number_seq') AS value`) as [{ value: bigint }];
    const document = InventoryDocument.create({
      id: this.ids.next(),
      number: `INV-${String(sequence.value).padStart(6, '0')}`,
      type: 'sale_shipment',
      warehouseId,
      reason: null,
      reference: shipmentNumber,
      occurredAt: input.now,
      createdBy: input.staff,
      now: input.now,
      lineIds: variants.map(() => this.ids.next()),
      lines: variants.map((variantId) => ({
        variantId,
        locationId: location.id,
        quantity: quantities.get(variantId) as number,
      })),
    });
    if (!document.ok) throw new Rollback(document.error);
    const posted = await this.ledger.postIn(
      tx,
      document.value,
      null,
      input.staff,
      input.now,
      reservations.map((row) => ({ id: row.id, variantId: row.variant_id, quantity: Number(row.quantity) })),
    );
    if (!posted.ok) throw new Rollback(posted.error);
    const costByVariant = new Map(
      posted.value.map((movement) => [movement.variantId, movement.unitCostCents]),
    );

    // 4. Pedido: cantidades despachadas, costo de venta y estado.
    const costs = new Map(lines.map((line) => [line.id, costByVariant.get(line.variantId) as number]));
    order.markDispatched(costs);
    for (const line of lines) {
      await tx.salesOrderLine.update({
        where: { id: line.id },
        data: {
          quantityShipped: new Prisma.Decimal(line.quantity),
          unitCostAtSale: centsToSoles(costs.get(line.id) as number),
        },
      });
    }
    await writeHeader(tx, order, input.expectedVersion);

    // 5. Despacho con sus ítems y el primer evento de seguimiento.
    const shipmentId = this.ids.next();
    await tx.shipment.create({
      data: {
        id: shipmentId,
        number: shipmentNumber,
        salesOrderId: s.id,
        warehouseId,
        status: 'dispatched',
        trackingNumber: input.trackingNumber,
        estimatedFrom: dateOrNull(s.shipping.estimatedFrom),
        estimatedTo: dateOrNull(s.shipping.estimatedTo),
        dispatchedAt: input.now,
        inventoryDocumentId: document.value.snapshot().id,
        items: {
          createMany: {
            data: lines.map((line) => ({
              id: this.ids.next(),
              salesOrderLineId: line.id,
              variantId: line.variantId,
              quantity: new Prisma.Decimal(line.quantity),
            })),
          },
        },
        events: {
          create: {
            id: this.ids.next(),
            status: 'dispatched',
            description: `Despachado por ${input.staff.name}`.slice(0, 250),
            source: 'manual',
            occurredAt: input.now,
          },
        },
      },
    });
    return {
      shipmentId,
      number: shipmentNumber,
      warehouseId,
      inventoryDocumentId: document.value.snapshot().id,
      inventoryDocumentNumber: document.value.snapshot().number,
      lines: lines.map((line) => ({ salesOrderLineId: line.id, sku: line.sku, quantity: line.quantity })),
      orderStatus: order.status,
      orderVersion: order.version,
    };
  }
}

const notFoundError = () => DomainError.notFound('sales.order_not_found', 'El pedido de venta no existe');
const notFound = () => err(notFoundError());

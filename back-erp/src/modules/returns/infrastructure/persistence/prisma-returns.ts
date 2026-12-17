import { Inject, Injectable } from '@nestjs/common';
import { DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { InventoryDocument, type StaffRef } from '../../../inventory/domain/inventory-document';
import { PrismaStockLedger } from '../../../inventory/infrastructure/persistence/prisma-inventory';
import { centsToSoles, solesToCents } from '../../../inventory/infrastructure/persistence/stock-summaries';
import {
  type ReturnInspection,
  type ReturnReceiptFilter,
  type ReturnReceiptQueries,
  type ReturnReceiptRepository,
  type ReturnReceiptRow,
  type ReturnSources,
} from '../../application/ports';
import { returnInspectedMessage } from '../../application/return-events';
import {
  type Destination,
  type ItemCondition,
  type ReceiptStatus,
  ReturnReceipt,
  type ReturnSource,
} from '../../domain/return-receipt';

type Client = Prisma.TransactionClient | PrismaService;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INCLUDE = {
  salesOrder: { select: { number: true } },
  items: { orderBy: { id: 'asc' } },
} as const satisfies Prisma.ReturnReceiptInclude;

type Row = Prisma.ReturnReceiptGetPayload<{ include: typeof INCLUDE }>;

function toDomain(row: Row): ReturnReceipt {
  return ReturnReceipt.rehydrate({
    id: row.id,
    number: row.number,
    externalReturnId: row.externalReturnId,
    externalReturnNumber: Number(row.externalReturnNumber),
    externalOrderId: row.externalOrderId,
    salesOrderId: row.salesOrderId,
    salesOrderNumber: row.salesOrder.number,
    warehouseId: row.warehouseId,
    status: row.status as ReceiptStatus,
    reason: {
      code: row.reasonCode,
      name: row.reasonName,
      restockable: row.reasonRestockable,
      isDefect: row.reasonIsDefect,
    },
    customerComment: row.customerComment,
    customer: { name: row.customerName, email: row.customerEmail },
    approvedAt: row.approvedAt,
    receivedAt: row.receivedAt,
    inspectedAt: row.inspectedAt,
    inspectedBy:
      row.inspectedByUserId === null
        ? null
        : { userId: row.inspectedByUserId, name: row.inspectedByName ?? '' },
    inventoryDocumentId: row.inventoryDocumentId,
    items: row.items.map((item) => ({
      id: item.id,
      salesOrderLineId: item.salesOrderLineId,
      externalLineId: item.externalLineId,
      variantId: item.variantId,
      sku: item.sku,
      productName: item.productName,
      quantity: Number(item.quantity),
      requestedRefundCents: Number(item.requestedRefundCents),
      unitCostCents: solesToCents(item.unitCost),
      condition: item.condition as ItemCondition | null,
      destination: item.destination as Destination | null,
      accepted: item.accepted,
      notes: item.notes,
    })),
    createdAt: row.createdAt,
    version: row.version,
  });
}

async function load(db: Client, where: Prisma.ReturnReceiptWhereUniqueInput): Promise<ReturnReceipt | null> {
  const row = await db.returnReceipt.findUnique({ where, include: INCLUDE });
  return row === null ? null : toDomain(row);
}

/** Corta la transacción devolviendo un error de dominio (deshace lo escrito). */
class Rollback extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

@Injectable()
export class PrismaReturnReceiptRepository implements ReturnReceiptRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string): Promise<ReturnReceipt | null> {
    return UUID.test(id) ? load(this.prisma, { id }) : Promise.resolve(null);
  }

  findByExternal(externalReturnId: string): Promise<ReturnReceipt | null> {
    return load(this.prisma, { externalReturnId });
  }

  async create(receipt: ReturnReceipt): Promise<boolean> {
    const s = receipt.snapshot();
    try {
      await this.prisma.returnReceipt.create({
        data: {
          id: s.id,
          number: s.number,
          externalReturnId: s.externalReturnId,
          externalReturnNumber: BigInt(s.externalReturnNumber),
          externalOrderId: s.externalOrderId,
          salesOrderId: s.salesOrderId,
          warehouseId: s.warehouseId,
          status: s.status,
          reasonCode: s.reason.code,
          reasonName: s.reason.name,
          reasonRestockable: s.reason.restockable,
          reasonIsDefect: s.reason.isDefect,
          customerComment: s.customerComment,
          customerName: s.customer.name,
          customerEmail: s.customer.email,
          approvedAt: s.approvedAt,
          createdAt: s.createdAt,
          version: s.version,
          items: {
            createMany: {
              data: s.items.map((item) => ({
                id: item.id,
                salesOrderLineId: item.salesOrderLineId,
                externalLineId: item.externalLineId,
                variantId: item.variantId,
                sku: item.sku,
                productName: item.productName,
                quantity: new Prisma.Decimal(item.quantity),
                requestedRefundCents: BigInt(item.requestedRefundCents),
                unitCost: item.unitCostCents === null ? null : centsToSoles(item.unitCostCents),
              })),
            },
          },
        },
      });
      return true;
    } catch (error) {
      // Dos entregas del mismo evento a la vez: la segunda choca con el índice único.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }
}

@Injectable()
export class PrismaReturnSources implements ReturnSources {
  constructor(private readonly prisma: PrismaService) {}

  async forEcommerceOrder(externalOrderId: string): Promise<ReturnSource | null> {
    const order = await this.prisma.salesOrder.findUnique({
      where: { channel_externalReference: { channel: 'ecommerce', externalReference: externalOrderId } },
      select: { id: true, number: true },
    });
    if (order === null) return null;
    const lines = await this.prisma.$queryRaw<
      {
        id: string;
        external_line_id: string | null;
        variant_id: string;
        sku: string;
        description: string;
        returnable: Prisma.Decimal;
        unit_cost_at_sale: Prisma.Decimal | null;
        warehouse_id: string | null;
      }[]
    >`
      SELECT l.id, l.external_line_id, l.variant_id, l.sku, l.description,
             l.quantity_shipped - l.quantity_returned AS returnable, l.unit_cost_at_sale,
             (SELECT s.warehouse_id FROM shipment_items i JOIN shipments s ON s.id = i.shipment_id
              WHERE i.sales_order_line_id = l.id ORDER BY s.dispatched_at DESC NULLS LAST LIMIT 1) AS warehouse_id
      FROM sales_order_lines l
      WHERE l.sales_order_id = ${order.id}::uuid AND l.external_line_id IS NOT NULL
      ORDER BY l.line_number`;
    return {
      salesOrderId: order.id,
      salesOrderNumber: order.number,
      lines: lines.map((line) => ({
        id: line.id,
        externalLineId: line.external_line_id as string,
        variantId: line.variant_id,
        sku: line.sku,
        productName: line.description,
        returnableQuantity: Number(line.returnable),
        unitCostCents: solesToCents(line.unit_cost_at_sale),
        warehouseId: line.warehouse_id,
      })),
    };
  }
}

@Injectable()
export class PrismaReturnInspection implements ReturnInspection {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PrismaStockLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async inspect(input: {
    readonly receiptId: string;
    readonly expectedVersion: number;
    readonly decide: (receipt: ReturnReceipt) => Result<void, DomainError>;
    readonly staff: StaffRef;
    readonly now: Date;
  }): Promise<Result<ReturnReceipt, DomainError>> {
    if (!UUID.test(input.receiptId)) return notFound();
    try {
      return ok(await this.prisma.$transaction((tx) => this.inspectIn(tx, input)));
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      throw error;
    }
  }

  private async inspectIn(
    tx: Prisma.TransactionClient,
    input: {
      readonly receiptId: string;
      readonly expectedVersion: number;
      readonly decide: (receipt: ReturnReceipt) => Result<void, DomainError>;
      readonly staff: StaffRef;
      readonly now: Date;
    },
  ): Promise<ReturnReceipt> {
    // 1. Recepción bloqueada (orden: recepción → líneas del pedido → libro de stock).
    await tx.$queryRaw`SELECT id FROM return_receipts WHERE id = ${input.receiptId}::uuid FOR UPDATE`;
    const receipt = await load(tx, { id: input.receiptId });
    if (receipt === null) throw new Rollback(notFoundError());
    if (receipt.version !== input.expectedVersion) {
      throw new Rollback(
        DomainError.conflict('returns.version_mismatch', 'Otro usuario modificó la devolución: recárgala', {
          version: receipt.version,
        }),
      );
    }
    const decided = input.decide(receipt);
    if (!decided.ok) throw new Rollback(decided.error);
    const s = receipt.snapshot();

    // 2. Lo aceptado no supera lo despachado y aún no devuelto de cada línea.
    const accepted = receipt.acceptedBySalesLine();
    if (accepted.size > 0) {
      const lineIds = [...accepted.keys()].sort();
      const rows = await tx.$queryRaw<{ id: string; sku: string; returnable: Prisma.Decimal }[]>`
        SELECT id, sku, quantity_shipped - quantity_returned AS returnable FROM sales_order_lines
        WHERE id = ANY(${lineIds}::uuid[]) ORDER BY id FOR UPDATE`;
      const exceeded = rows.find((row) => Number(row.returnable) < (accepted.get(row.id) ?? 0));
      if (exceeded !== undefined) {
        throw new Rollback(
          DomainError.businessRule(
            'returns.quantity_exceeds_shipped',
            `De ${exceeded.sku} ya se recibió todo lo despachado`,
            { sku: exceeded.sku, returnable: Number(exceeded.returnable) },
          ),
        );
      }
    }

    // 3. Entrada por devolución (SUNAT 05) al costo con que salió, en la ubicación por defecto.
    const restock = receipt.restockLines();
    if (restock.length > 0) {
      const location = await tx.location.findFirst({
        where: { warehouseId: s.warehouseId, isDefault: true, isActive: true },
        select: { id: true },
      });
      if (location === null) {
        throw new Rollback(
          DomainError.businessRule(
            'returns.no_default_location',
            'El almacén no tiene ubicación por defecto',
          ),
        );
      }
      const [sequence] = (await tx.$queryRaw<
        { value: bigint }[]
      >`SELECT nextval('inventory_document_number_seq') AS value`) as [{ value: bigint }];
      const document = InventoryDocument.create({
        id: this.ids.next(),
        number: `INV-${String(sequence.value).padStart(6, '0')}`,
        type: 'customer_return',
        warehouseId: s.warehouseId,
        reason: `Devolución ${s.number} (${s.reason.name})`,
        reference: s.number,
        occurredAt: s.receivedAt ?? input.now,
        createdBy: input.staff,
        now: input.now,
        lineIds: restock.map(() => this.ids.next()),
        lines: restock.map((line) => ({
          variantId: line.variantId,
          locationId: location.id,
          quantity: line.quantity,
          toStatus: line.toStatus,
          unitCostCents: line.unitCostCents,
        })),
      });
      if (!document.ok) throw new Rollback(document.error);
      const posted = await this.ledger.postIn(tx, document.value, null, input.staff, input.now);
      if (!posted.ok) throw new Rollback(posted.error);
      receipt.attachDocument(document.value.snapshot().id);
      for (const [lineId, quantity] of accepted) {
        await tx.$executeRaw`
          UPDATE sales_order_lines SET quantity_returned = quantity_returned + ${quantity}
          WHERE id = ${lineId}::uuid`;
      }
    }

    // 4. Recepción inspeccionada y `ReturnInspected` para la tienda.
    const after = receipt.snapshot();
    const updated = await tx.returnReceipt.updateMany({
      where: { id: after.id, version: input.expectedVersion },
      data: {
        status: after.status,
        receivedAt: after.receivedAt,
        inspectedAt: after.inspectedAt,
        inspectedByUserId: after.inspectedBy?.userId ?? null,
        inspectedByName: after.inspectedBy?.name.slice(0, 200) ?? null,
        inventoryDocumentId: after.inventoryDocumentId,
        version: after.version,
      },
    });
    if (updated.count !== 1) {
      throw new Rollback(
        DomainError.conflict('returns.version_mismatch', 'Otro usuario modificó la devolución'),
      );
    }
    for (const item of after.items) {
      await tx.returnReceiptItem.update({
        where: { id: item.id },
        data: {
          condition: item.condition,
          destination: item.destination,
          accepted: item.accepted,
          notes: item.notes,
        },
      });
    }
    const message = returnInspectedMessage(receipt, this.ids.next());
    if (message !== null) await writeOutbox(tx, [message]);
    return receipt;
  }
}

@Injectable()
export class PrismaReturnReceiptQueries implements ReturnReceiptQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: ReturnReceiptFilter): Promise<{ items: ReturnReceiptRow[]; total: number }> {
    const q = filter.q?.trim() ?? '';
    const where: Prisma.ReturnReceiptWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(q.length === 0
        ? {}
        : {
            OR: [
              { number: { contains: q, mode: 'insensitive' } },
              { salesOrder: { number: { contains: q, mode: 'insensitive' } } },
              { customerName: { contains: q, mode: 'insensitive' } },
              { customerEmail: { contains: q.toLowerCase() } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.returnReceipt.findMany({
        where,
        include: {
          salesOrder: { select: { number: true } },
          warehouse: { select: { name: true } },
          items: { select: { quantity: true } },
        },
        // Lo que espera llegar primero (los más antiguos arriba).
        orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.returnReceipt.count({ where }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status as ReceiptStatus,
        salesOrderId: row.salesOrderId,
        salesOrderNumber: row.salesOrder.number,
        warehouseId: row.warehouseId,
        warehouseName: row.warehouse.name,
        reasonName: row.reasonName,
        customerName: row.customerName,
        units: row.items.reduce((sum, item) => sum + Number(item.quantity), 0),
        approvedAt: row.approvedAt,
        inspectedAt: row.inspectedAt,
        createdAt: row.createdAt,
      })),
    };
  }
}

function notFoundError(): DomainError {
  return DomainError.notFound('returns.not_found', 'No encontramos esa devolución');
}

function notFound(): Result<never, DomainError> {
  return err(notFoundError());
}

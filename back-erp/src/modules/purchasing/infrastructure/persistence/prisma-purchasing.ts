import { Inject, Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, rateToBasisPoints } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { InventoryDocument, type StaffRef } from '../../../inventory/domain/inventory-document';
import { PrismaStockLedger } from '../../../inventory/infrastructure/persistence/prisma-inventory';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type GoodsReceiptFilter,
  type GoodsReceiptRow,
  type GoodsReceiptView,
  type GoodsReceiving,
  type Page,
  type PurchaseOrderFilter,
  type PurchaseOrderRepository,
  type PurchaseOrderRow,
  type PurchaseOrderView,
  type PurchasingDirectory,
  type PurchasingQueries,
  type SupplierFilter,
  type SupplierRepository,
  type SupplierRow,
  type VariantRef,
  type WarehouseRef,
} from '../../application/ports';
import { type GoodsReceiptProps, type ReceiptInput, receiveGoods } from '../../domain/goods-receipt';
import {
  isIncoterm,
  PurchaseOrder,
  type PurchaseOrderStatus,
  type TaxCategory,
} from '../../domain/purchase-order';
import {
  type BankAccountKind,
  type PartyDocumentType,
  type PurchaseCurrency,
  Supplier,
  type SupplierKind,
  type SupplierStatus,
  type VerificationStatus,
} from '../../domain/supplier';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isoDate = (value: Date | null): string | null =>
  value === null ? null : value.toISOString().slice(0, 10);
const dateOf = (value: string | null): Date | null =>
  value === null ? null : new Date(`${value}T00:00:00Z`);
const padded = (prefix: string, value: bigint) => `${prefix}-${String(value).padStart(6, '0')}`;
/** Decimal de la BD → texto con `digits` decimales (null se mantiene). */
const fixed = (value: Prisma.Decimal | null, digits: number): string | null =>
  value === null ? null : value.toFixed(digits);
/** Texto canónico del dominio → Decimal de la BD (null se mantiene). */
const decimalOf = (value: string | null): Prisma.Decimal | null =>
  value === null ? null : new Prisma.Decimal(value);
/** Filtro opcional: Prisma ignora `undefined`. */
const optional = <T>(value: T | null): T | undefined => value ?? undefined;
/** Id de un filtro: si no es un UUID no filtra (como si no viniera). */
const idFilter = (value: string | null): string | undefined =>
  value !== null && UUID.test(value) ? value : undefined;
/** Búsqueda de texto: sin texto no agrega condiciones. */
function textSearch<T>(q: string | null, build: (text: string) => T[]): { OR?: T[] } {
  const text = q?.trim() ?? '';
  return text.length === 0 ? {} : { OR: build(text) };
}

/** Corta la transacción devolviendo un error de dominio (deshace lo escrito). */
class Rollback extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

// ─── Proveedores ─────────────────────────────────────────────────────────────

const SUPPLIER_INCLUDE = {
  contacts: { orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }] },
  bankAccounts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} as const satisfies Prisma.SupplierInclude;

type SupplierRecord = Prisma.SupplierGetPayload<{ include: typeof SUPPLIER_INCLUDE }>;

function supplierFrom(row: SupplierRecord): Supplier {
  return Supplier.rehydrate({
    id: row.id,
    documentType: row.documentType as PartyDocumentType,
    documentNumber: row.documentNumber,
    legalName: row.legalName,
    tradeName: row.tradeName,
    kind: row.kind as SupplierKind,
    country: row.country,
    fiscalAddress: row.fiscalAddress,
    ubigeoCode: row.ubigeoCode,
    paymentTermsDays: row.paymentTermsDays,
    currency: row.currency as PurchaseCurrency,
    isPerceptionAgent: row.isPerceptionAgent,
    isWithholdingAgent: row.isWithholdingAgent,
    isGoodTaxpayer: row.isGoodTaxpayer,
    email: row.email,
    phone: row.phone,
    website: row.website,
    notes: row.notes,
    status: row.status as SupplierStatus,
    contacts: row.contacts.map((contact) => ({
      id: contact.id,
      name: contact.name,
      role: contact.role,
      email: contact.email,
      phone: contact.phone,
      isPrimary: contact.isPrimary,
    })),
    bankAccounts: row.bankAccounts.map((account) => ({
      id: account.id,
      kind: account.kind as BankAccountKind,
      bankName: account.bankName,
      currency: account.currency as PurchaseCurrency,
      accountNumber: account.accountNumber,
      cci: account.cci,
      holderName: account.holderName,
      verificationStatus: account.verificationStatus as VerificationStatus,
      verificationMethod: account.verificationMethod,
      verifiedByUserId: account.verifiedByUserId,
      verifiedAt: account.verifiedAt,
      createdByUserId: account.createdByUserId ?? '',
      isActive: account.isActive,
      createdAt: account.createdAt,
    })),
    createdAt: row.createdAt,
    version: row.version,
  });
}

function supplierColumns(supplier: Supplier) {
  const s = supplier.snapshot();
  return {
    legalName: s.legalName,
    tradeName: s.tradeName,
    kind: s.kind,
    country: s.country,
    fiscalAddress: s.fiscalAddress,
    ubigeoCode: s.ubigeoCode,
    paymentTermsDays: s.paymentTermsDays,
    currency: s.currency,
    isPerceptionAgent: s.isPerceptionAgent,
    isWithholdingAgent: s.isWithholdingAgent,
    isGoodTaxpayer: s.isGoodTaxpayer,
    email: s.email,
    phone: s.phone,
    website: s.website,
    notes: s.notes,
    status: s.status,
    version: s.version,
  };
}

@Injectable()
export class PrismaSupplierRepository implements SupplierRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Supplier | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.supplier.findUnique({ where: { id }, include: SUPPLIER_INCLUDE });
    return row === null ? null : supplierFrom(row);
  }

  async findByBankAccount(accountId: string): Promise<Supplier | null> {
    if (!UUID.test(accountId)) return null;
    const account = await this.prisma.supplierBankAccount.findUnique({
      where: { id: accountId },
      select: { supplierId: true },
    });
    return account === null ? null : this.findById(account.supplierId);
  }

  async create(supplier: Supplier): Promise<boolean> {
    const s = supplier.snapshot();
    try {
      await this.prisma.supplier.create({
        data: {
          id: s.id,
          documentType: s.documentType,
          documentNumber: s.documentNumber,
          createdAt: s.createdAt,
          ...supplierColumns(supplier),
          contacts: {
            create: s.contacts.map(({ id, name, role, email, phone, isPrimary }) => ({
              id,
              name,
              role,
              email,
              phone,
              isPrimary,
            })),
          },
        },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
  }

  async save(supplier: Supplier, expectedVersion: number): Promise<boolean> {
    const s = supplier.snapshot();
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.supplier.updateMany({
        where: { id: s.id, version: expectedVersion },
        data: supplierColumns(supplier),
      });
      if (updated.count !== 1) return false;
      await tx.supplierContact.deleteMany({
        where: { supplierId: s.id, id: { notIn: s.contacts.map((c) => c.id) } },
      });
      for (const contact of s.contacts) {
        const { id, ...data } = contact;
        await tx.supplierContact.upsert({
          where: { id },
          create: { id, supplierId: s.id, ...data },
          update: data,
        });
      }
      for (const account of s.bankAccounts) {
        const data = {
          verificationStatus: account.verificationStatus,
          verificationMethod: account.verificationMethod,
          verifiedByUserId: account.verifiedByUserId,
          verifiedAt: account.verifiedAt,
          isActive: account.isActive,
        };
        await tx.supplierBankAccount.upsert({
          where: { id: account.id },
          create: {
            id: account.id,
            supplierId: s.id,
            kind: account.kind,
            bankName: account.bankName,
            currency: account.currency,
            accountNumber: account.accountNumber,
            cci: account.cci,
            holderName: account.holderName,
            createdByUserId: account.createdByUserId,
            createdAt: account.createdAt,
            ...data,
          },
          update: data,
        });
      }
      return true;
    });
  }
}

// ─── Órdenes de compra ───────────────────────────────────────────────────────

const ORDER_INCLUDE = {
  lines: { orderBy: { lineNumber: 'asc' } },
} as const satisfies Prisma.PurchaseOrderInclude;

type OrderRecord = Prisma.PurchaseOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

function orderFrom(row: OrderRecord): PurchaseOrder {
  return PurchaseOrder.rehydrate({
    id: row.id,
    number: row.number,
    supplierId: row.supplierId,
    warehouseId: row.warehouseId ?? '',
    currency: row.currency as PurchaseCurrency,
    exchangeRate: fixed(row.exchangeRate, 6),
    paymentTermsDays: row.paymentTermsDays,
    expectedAt: isoDate(row.expectedAt),
    deliveryAddress: row.deliveryAddress,
    notes: row.notes,
    incoterm: row.incoterm !== null && isIncoterm(row.incoterm) ? row.incoterm : null,
    status: row.status as PurchaseOrderStatus,
    revision: row.revision,
    lines: row.lines.map((line) => ({
      id: line.id,
      lineNumber: line.lineNumber,
      variantId: line.variantId ?? '',
      description: line.description,
      purchaseUomCode: line.purchaseUomCode,
      uomFactor: Number(line.uomFactor),
      quantity: Number(line.quantity),
      quantityReceived: Number(line.quantityReceived),
      unitPrice: line.unitPrice.toFixed(6),
      discountPercent: fixed(line.discountPercent, 2),
      taxCategory: line.taxCategory as TaxCategory,
      lineTotalCents: Number(line.lineTotalCents),
      expectedAt: isoDate(line.expectedAt),
    })),
    subtotalCents: Number(row.subtotalCents),
    taxCents: Number(row.taxCents),
    totalCents: Number(row.totalCents),
    approvalRequestId: row.approvalRequestId,
    approvedAt: row.approvedAt,
    sentAt: row.sentAt,
    closedAt: row.closedAt,
    cancelledAt: row.cancelledAt,
    statusReason: row.statusReason,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    version: row.version,
  });
}

function orderColumns(order: PurchaseOrder) {
  const s = order.snapshot();
  return {
    supplierId: s.supplierId,
    warehouseId: s.warehouseId,
    status: s.status,
    revision: s.revision,
    currency: s.currency,
    exchangeRate: decimalOf(s.exchangeRate),
    paymentTermsDays: s.paymentTermsDays,
    expectedAt: dateOf(s.expectedAt),
    deliveryAddress: s.deliveryAddress,
    notes: s.notes,
    incoterm: s.incoterm ?? null,
    subtotalCents: BigInt(s.subtotalCents),
    taxCents: BigInt(s.taxCents),
    totalCents: BigInt(s.totalCents),
    approvalRequestId: s.approvalRequestId,
    approvedAt: s.approvedAt,
    sentAt: s.sentAt,
    closedAt: s.closedAt,
    cancelledAt: s.cancelledAt,
    statusReason: s.statusReason,
    version: s.version,
  };
}

function lineColumns(order: PurchaseOrder) {
  return order.snapshot().lines.map((line) => ({
    id: line.id,
    purchaseOrderId: order.id,
    lineNumber: line.lineNumber,
    variantId: line.variantId,
    description: line.description,
    purchaseUomCode: line.purchaseUomCode,
    uomFactor: new Prisma.Decimal(line.uomFactor),
    quantity: new Prisma.Decimal(line.quantity),
    quantityReceived: new Prisma.Decimal(line.quantityReceived),
    unitPrice: new Prisma.Decimal(line.unitPrice),
    discountPercent: decimalOf(line.discountPercent),
    taxCategory: line.taxCategory,
    lineTotalCents: BigInt(line.lineTotalCents),
    expectedAt: dateOf(line.expectedAt),
  }));
}

/**
 * Guarda la orden si sigue en la versión leída. Las líneas de un borrador se reemplazan (ids nuevos);
 * después solo cambia lo recibido (las recepciones apuntan a ellas).
 */
async function writeOrder(
  db: Prisma.TransactionClient,
  order: PurchaseOrder,
  expectedVersion: number,
): Promise<boolean> {
  const updated = await db.purchaseOrder.updateMany({
    where: { id: order.id, version: expectedVersion },
    data: orderColumns(order),
  });
  if (updated.count !== 1) return false;
  const lines = lineColumns(order);
  const existing = new Set(
    (await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: order.id }, select: { id: true } })).map(
      (row) => row.id,
    ),
  );
  await db.purchaseOrderLine.deleteMany({
    where: { purchaseOrderId: order.id, id: { notIn: lines.map((line) => line.id) } },
  });
  const fresh = lines.filter((line) => !existing.has(line.id));
  if (fresh.length > 0) await db.purchaseOrderLine.createMany({ data: fresh });
  for (const line of lines.filter((candidate) => existing.has(candidate.id))) {
    await db.purchaseOrderLine.update({
      where: { id: line.id },
      data: { quantityReceived: line.quantityReceived },
    });
  }
  return true;
}

@Injectable()
export class PrismaPurchaseOrderRepository implements PurchaseOrderRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<PurchaseOrder | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.purchaseOrder.findUnique({ where: { id }, include: ORDER_INCLUDE });
    return row === null ? null : orderFrom(row);
  }

  async nextNumber(): Promise<string> {
    const [row] = await this.prisma.$queryRaw<
      { value: bigint }[]
    >`SELECT nextval('purchase_order_number_seq') AS value`;
    return padded('OC', row?.value ?? 0n);
  }

  async create(order: PurchaseOrder): Promise<void> {
    const s = order.snapshot();
    await this.prisma.$transaction(async (tx) => {
      await tx.purchaseOrder.create({
        data: {
          id: s.id,
          number: s.number,
          kind: 'goods',
          createdByUserId: s.createdByUserId,
          createdAt: s.createdAt,
          ...orderColumns(order),
        },
      });
      await tx.purchaseOrderLine.createMany({ data: lineColumns(order) });
    });
  }

  save(order: PurchaseOrder, expectedVersion: number): Promise<boolean> {
    return this.prisma.$transaction((tx) => writeOrder(tx, order, expectedVersion));
  }
}

// ─── Datos de otros módulos ──────────────────────────────────────────────────

@Injectable()
export class PrismaPurchasingDirectory implements PurchasingDirectory {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queryBus: QueryBus,
  ) {}

  async warehouse(id: string): Promise<WarehouseRef | null> {
    if (!UUID.test(id)) return null;
    return this.prisma.warehouse.findUnique({
      where: { id },
      select: { id: true, code: true, name: true, isActive: true },
    });
  }

  async variants(ids: readonly string[]): Promise<VariantRef[]> {
    const rows = await this.prisma.variant.findMany({
      where: { id: { in: ids.filter((id) => UUID.test(id)) } },
      select: {
        id: true,
        sku: true,
        status: true,
        isPurchasable: true,
        isStockable: true,
        product: { select: { name: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      sku: row.sku,
      productName: row.product.name,
      purchasable: row.status !== 'archived' && row.isPurchasable && row.isStockable,
    }));
  }

  async igvRateBasisPoints(on: IsoDate): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', 'igv_rate', on),
    );
    return setting.ok && setting.value.decimalValue !== null
      ? rateToBasisPoints(setting.value.decimalValue)
      : null;
  }

  async exchangeRate(currency: 'USD', on: IsoDate): Promise<string | null> {
    const row = await this.prisma.exchangeRate.findFirst({
      where: { currency, source: 'sunat', date: { lte: new Date(`${on}T00:00:00Z`) } },
      orderBy: { date: 'desc' },
    });
    return fixed(row?.sell ?? null, 6);
  }
}

// ─── Recepción ───────────────────────────────────────────────────────────────

@Injectable()
export class PrismaGoodsReceiving implements GoodsReceiving {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PrismaStockLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async receive(input: {
    readonly orderId: string;
    readonly expectedVersion: number;
    readonly receipt: ReceiptInput;
    readonly staff: StaffRef;
    readonly now: Date;
  }): Promise<Result<{ receipt: GoodsReceiptProps; orderVersion: number }, DomainError>> {
    if (!UUID.test(input.orderId)) {
      return err(DomainError.notFound('purchasing.order_not_found', 'No encontramos esa orden de compra'));
    }
    try {
      return ok(await this.prisma.$transaction((tx) => this.receiveIn(tx, input)));
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      throw error;
    }
  }

  private async receiveIn(
    tx: Prisma.TransactionClient,
    input: {
      readonly orderId: string;
      readonly expectedVersion: number;
      readonly receipt: ReceiptInput;
      readonly staff: StaffRef;
      readonly now: Date;
    },
  ): Promise<{ receipt: GoodsReceiptProps; orderVersion: number }> {
    // 1. Orden bloqueada (orden de bloqueo: orden → libro de stock).
    await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${input.orderId}::uuid FOR UPDATE`;
    const row = await tx.purchaseOrder.findUnique({ where: { id: input.orderId }, include: ORDER_INCLUDE });
    if (row === null) {
      throw new Rollback(
        DomainError.notFound('purchasing.order_not_found', 'No encontramos esa orden de compra'),
      );
    }
    const order = orderFrom(row);
    if (order.version !== input.expectedVersion) {
      throw new Rollback(
        DomainError.conflict('purchasing.version_mismatch', 'Otro usuario modificó la orden: recárgala', {
          version: order.version,
        }),
      );
    }
    const [sequence] = await tx.$queryRaw<
      { value: bigint }[]
    >`SELECT nextval('goods_receipt_number_seq') AS value`;
    const planned = receiveGoods(
      order,
      input.receipt,
      {
        receipt: this.ids.next(),
        number: padded('REC', sequence?.value ?? 0n),
        lines: input.receipt.lines.map(() => this.ids.next()),
      },
      input.staff,
      input.now,
    );
    if (!planned.ok) throw new Rollback(planned.error);
    const { receipt, stock } = planned.value;

    // 2. Entrada al stock (SUNAT 02) en la ubicación por defecto del almacén, al costo de la orden.
    let inventoryDocumentId: string | null = null;
    if (stock.length > 0) {
      const warehouse = await tx.warehouse.findUnique({
        where: { id: receipt.warehouseId },
        select: {
          isActive: true,
          locations: { where: { isDefault: true, isActive: true }, select: { id: true } },
        },
      });
      if (warehouse === null || !warehouse.isActive) {
        throw new Rollback(
          DomainError.businessRule('purchasing.warehouse_inactive', 'El almacén está inactivo'),
        );
      }
      const location = warehouse.locations[0];
      if (location === undefined) {
        throw new Rollback(
          DomainError.businessRule(
            'purchasing.no_default_location',
            'El almacén no tiene ubicación por defecto',
          ),
        );
      }
      const [docSequence] = await tx.$queryRaw<
        { value: bigint }[]
      >`SELECT nextval('inventory_document_number_seq') AS value`;
      const s = order.snapshot();
      const guide =
        receipt.supplierGuideSeries === null
          ? ''
          : ` · Guía ${receipt.supplierGuideSeries}-${receipt.supplierGuideNumber}`;
      const document = InventoryDocument.create({
        id: this.ids.next(),
        number: padded('INV', docSequence?.value ?? 0n),
        type: 'purchase_receipt',
        warehouseId: receipt.warehouseId,
        reason: `Recepción ${receipt.number} de la ${s.number}`,
        reference: `${s.number}${guide}`,
        occurredAt: receipt.receivedAt,
        createdBy: input.staff,
        now: input.now,
        lineIds: stock.map(() => this.ids.next()),
        lines: stock.map((entry) => ({
          variantId: entry.variantId,
          locationId: location.id,
          quantity: entry.quantity,
          toStatus: entry.toStatus,
          unitCostCents: entry.unitCostCents,
        })),
      });
      if (!document.ok) throw new Rollback(document.error);
      const posted = await this.ledger.postIn(tx, document.value, null, input.staff, input.now);
      if (!posted.ok) throw new Rollback(posted.error);
      inventoryDocumentId = document.value.snapshot().id;
    }

    // 3. Recepción (inmutable) y orden con lo recibido.
    await tx.goodsReceipt.create({
      data: {
        id: receipt.id,
        number: receipt.number,
        purchaseOrderId: receipt.purchaseOrderId,
        supplierId: receipt.supplierId,
        warehouseId: receipt.warehouseId,
        status: 'posted',
        supplierGuideSeries: receipt.supplierGuideSeries,
        supplierGuideNumber: receipt.supplierGuideNumber,
        receivedAt: receipt.receivedAt,
        receivedByUserId: input.staff.userId,
        inventoryDocumentId,
        notes: receipt.notes,
        createdAt: receipt.createdAt,
        lines: {
          create: receipt.lines.map((line) => ({
            id: line.id,
            purchaseOrderLineId: line.purchaseOrderLineId,
            variantId: line.variantId,
            quantityReceived: new Prisma.Decimal(line.quantityReceived),
            quantityAccepted: new Prisma.Decimal(line.quantityAccepted),
            quantityRejected: new Prisma.Decimal(line.quantityRejected),
            rejectionReason: line.rejectionReason,
            unitCost: new Prisma.Decimal(line.unitCost),
            toStatus: line.quantityAccepted > 0 ? line.toStatus : null,
          })),
        },
      },
    });
    if (!(await writeOrder(tx, order, input.expectedVersion))) {
      throw new Rollback(
        DomainError.conflict('purchasing.version_mismatch', 'Otro usuario modificó la orden'),
      );
    }
    return { receipt: { ...receipt, inventoryDocumentId }, orderVersion: order.version };
  }
}

// ─── Consultas ───────────────────────────────────────────────────────────────

const OPEN_ORDER_STATUSES: PurchaseOrderStatus[] = [
  'draft',
  'pending_approval',
  'approved',
  'sent',
  'partially_received',
];

const RECEIPT_ROW_INCLUDE = {
  purchaseOrder: { select: { number: true } },
  supplier: { select: { legalName: true } },
  warehouse: { select: { code: true } },
  lines: { select: { quantityAccepted: true, quantityRejected: true } },
} as const satisfies Prisma.GoodsReceiptInclude;

type ReceiptRowRecord = Prisma.GoodsReceiptGetPayload<{ include: typeof RECEIPT_ROW_INCLUDE }>;

function receiptRow(row: ReceiptRowRecord): GoodsReceiptRow {
  return {
    id: row.id,
    number: row.number,
    purchaseOrderId: row.purchaseOrderId ?? '',
    purchaseOrderNumber: row.purchaseOrder?.number ?? '',
    supplierName: row.supplier.legalName,
    warehouseCode: row.warehouse.code,
    supplierGuide:
      row.supplierGuideSeries === null ? null : `${row.supplierGuideSeries}-${row.supplierGuideNumber ?? ''}`,
    unitsAccepted: row.lines.reduce((sum, line) => sum + Number(line.quantityAccepted), 0),
    unitsRejected: row.lines.reduce((sum, line) => sum + Number(line.quantityRejected), 0),
    receivedAt: row.receivedAt,
    inventoryDocumentId: row.inventoryDocumentId,
  };
}

@Injectable()
export class PrismaPurchasingQueries implements PurchasingQueries {
  constructor(private readonly prisma: PrismaService) {}

  async listSuppliers(filter: SupplierFilter): Promise<Page<SupplierRow>> {
    const where: Prisma.SupplierWhereInput = {
      status: optional(filter.status),
      kind: optional(filter.kind),
      ...textSearch<Prisma.SupplierWhereInput>(filter.q, (q) => [
        { legalName: { contains: q, mode: 'insensitive' } },
        { tradeName: { contains: q, mode: 'insensitive' } },
        { documentNumber: { startsWith: q.toUpperCase() } },
      ]),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.supplier.findMany({
        where,
        orderBy: [{ legalName: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          _count: {
            select: {
              bankAccounts: { where: { verificationStatus: 'pending', isActive: true } },
              purchaseOrders: { where: { status: { in: OPEN_ORDER_STATUSES } } },
            },
          },
        },
      }),
      this.prisma.supplier.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        documentType: row.documentType,
        documentNumber: row.documentNumber,
        legalName: row.legalName,
        tradeName: row.tradeName,
        kind: row.kind as SupplierKind,
        status: row.status as SupplierStatus,
        currency: row.currency,
        paymentTermsDays: row.paymentTermsDays,
        pendingBankAccounts: row._count.bankAccounts,
        openOrders: row._count.purchaseOrders,
      })),
      total,
    };
  }

  async listOrders(filter: PurchaseOrderFilter): Promise<Page<PurchaseOrderRow>> {
    const where: Prisma.PurchaseOrderWhereInput = {
      status: optional(filter.status),
      supplierId: idFilter(filter.supplierId),
      warehouseId: idFilter(filter.warehouseId),
      ...textSearch<Prisma.PurchaseOrderWhereInput>(filter.q, (q) => [
        { number: { contains: q.toUpperCase() } },
        { supplier: { legalName: { contains: q, mode: 'insensitive' } } },
        { supplier: { documentNumber: { startsWith: q.toUpperCase() } } },
      ]),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchaseOrder.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          supplier: { select: { id: true, legalName: true, documentNumber: true } },
          warehouse: { select: { id: true, code: true, name: true } },
        },
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status as PurchaseOrderStatus,
        supplier: row.supplier,
        warehouse: row.warehouse ?? { id: '', code: '', name: '' },
        currency: row.currency,
        totalCents: Number(row.totalCents),
        expectedAt: isoDate(row.expectedAt),
        createdAt: row.createdAt,
      })),
      total,
    };
  }

  async order(id: string): Promise<PurchaseOrderView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.purchaseOrder.findUnique({
      where: { id },
      include: {
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { variant: { select: { sku: true, product: { select: { name: true } } } } },
        },
        supplier: { select: { id: true, legalName: true, documentNumber: true, status: true } },
        warehouse: { select: { id: true, code: true, name: true } },
        goodsReceipts: { orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }], include: RECEIPT_ROW_INCLUDE },
      },
    });
    if (row === null) return null;
    const [approval, creator] = await Promise.all([
      row.approvalRequestId === null
        ? null
        : this.prisma.approvalRequest.findUnique({
            where: { id: row.approvalRequestId },
            select: { id: true, status: true, decidedAt: true },
          }),
      this.prisma.user.findUnique({ where: { id: row.createdByUserId }, select: { fullName: true } }),
    ]);
    const domain = orderFrom({ ...row, lines: row.lines });
    return {
      id: row.id,
      number: row.number,
      status: row.status as PurchaseOrderStatus,
      revision: row.revision,
      supplier: { ...row.supplier, status: row.supplier.status as SupplierStatus },
      warehouse: row.warehouse ?? { id: '', code: '', name: '' },
      currency: row.currency,
      exchangeRate: fixed(row.exchangeRate, 6),
      paymentTermsDays: row.paymentTermsDays,
      expectedAt: isoDate(row.expectedAt),
      deliveryAddress: row.deliveryAddress,
      notes: row.notes,
      incoterm: row.incoterm,
      subtotalCents: Number(row.subtotalCents),
      taxCents: Number(row.taxCents),
      totalCents: Number(row.totalCents),
      totalPenCents: domain.totalPenCents,
      lines: row.lines.map((line) => ({
        id: line.id,
        lineNumber: line.lineNumber,
        variantId: line.variantId ?? '',
        sku: line.variant?.sku ?? '',
        productName: line.variant?.product.name ?? '',
        description: line.description,
        purchaseUomCode: line.purchaseUomCode,
        uomFactor: Number(line.uomFactor),
        quantity: Number(line.quantity),
        quantityReceived: Number(line.quantityReceived),
        quantityPending: Number(line.quantity) - Number(line.quantityReceived),
        unitPrice: line.unitPrice.toFixed(6),
        discountPercent: fixed(line.discountPercent, 2),
        taxCategory: line.taxCategory,
        lineTotalCents: Number(line.lineTotalCents),
        expectedAt: isoDate(line.expectedAt),
      })),
      approval:
        approval === null
          ? null
          : { requestId: approval.id, status: approval.status, decidedAt: approval.decidedAt },
      statusReason: row.statusReason,
      approvedAt: row.approvedAt,
      sentAt: row.sentAt,
      closedAt: row.closedAt,
      cancelledAt: row.cancelledAt,
      createdBy: { userId: row.createdByUserId, name: creator?.fullName ?? null },
      createdAt: row.createdAt,
      receipts: row.goodsReceipts.map(receiptRow),
      version: row.version,
    };
  }

  async listReceipts(filter: GoodsReceiptFilter): Promise<Page<GoodsReceiptRow>> {
    const where: Prisma.GoodsReceiptWhereInput = {
      purchaseOrderId: idFilter(filter.purchaseOrderId),
      warehouseId: idFilter(filter.warehouseId),
      receivedAt: { gte: optional(filter.from), lte: optional(filter.to) },
      ...textSearch<Prisma.GoodsReceiptWhereInput>(filter.q, (q) => [
        { number: { contains: q.toUpperCase() } },
        { purchaseOrder: { number: { contains: q.toUpperCase() } } },
        { supplierGuideNumber: { equals: q.replace(/^.*-/, '') } },
        { supplier: { legalName: { contains: q, mode: 'insensitive' } } },
      ]),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.goodsReceipt.findMany({
        where,
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: RECEIPT_ROW_INCLUDE,
      }),
      this.prisma.goodsReceipt.count({ where }),
    ]);
    return { items: rows.map(receiptRow), total };
  }

  async receipt(id: string): Promise<GoodsReceiptView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.goodsReceipt.findUnique({
      where: { id },
      include: {
        ...RECEIPT_ROW_INCLUDE,
        lines: {
          orderBy: { id: 'asc' },
          include: {
            purchaseOrderLine: { select: { lineNumber: true } },
            variant: { select: { sku: true, product: { select: { name: true } } } },
          },
        },
      },
    });
    if (row === null) return null;
    const [receiver, document] = await Promise.all([
      row.receivedByUserId === null
        ? null
        : this.prisma.user.findUnique({ where: { id: row.receivedByUserId }, select: { fullName: true } }),
      row.inventoryDocumentId === null
        ? null
        : this.prisma.inventoryDocument.findUnique({
            where: { id: row.inventoryDocumentId },
            select: { number: true },
          }),
    ]);
    return {
      ...receiptRow(row),
      supplierId: row.supplierId,
      warehouseId: row.warehouseId,
      receivedBy: { userId: row.receivedByUserId, name: receiver?.fullName ?? null },
      inventoryDocumentNumber: document?.number ?? null,
      notes: row.notes,
      lines: row.lines.map((line) => ({
        id: line.id,
        purchaseOrderLineId: line.purchaseOrderLineId,
        lineNumber: line.purchaseOrderLine?.lineNumber ?? null,
        variantId: line.variantId,
        sku: line.variant.sku,
        productName: line.variant.product.name,
        quantityReceived: Number(line.quantityReceived),
        quantityAccepted: Number(line.quantityAccepted),
        quantityRejected: Number(line.quantityRejected),
        rejectionReason: line.rejectionReason,
        toStatus: line.toStatus,
        unitCost: line.unitCost.toFixed(6),
      })),
    };
  }
}

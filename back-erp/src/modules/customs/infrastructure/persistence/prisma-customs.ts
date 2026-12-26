import { Inject, Injectable } from '@nestjs/common';
import { DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { InventoryDocument } from '../../../inventory/domain/inventory-document';
import { PrismaStockLedger } from '../../../inventory/infrastructure/persistence/prisma-inventory';
import {
  type CompanyAccountRef,
  type CustomsDirectory,
  type CustomsRepository,
  type DeleteDeclarationOutcome,
  type LandedCostLiquidator,
  type LiquidationRef,
  type RemoveCostOutcome,
  type SupplierRef,
} from '../../application/ports';
import { type DeclarationProps } from '../../domain/customs-declaration';
import {
  type FileOrderRef,
  ImportFile,
  type ImportFileProps,
  type ImportFileStatus,
  type Incoterm,
  ORDER_STATUSES_CLOSED,
  type TransportMode,
} from '../../domain/import-file';
import {
  type AllocationBasis,
  allocateCosts,
  type CostConcept,
  type CostInvoiceRef,
  type ImportCostProps,
} from '../../domain/landed-cost';

type Tx = Prisma.TransactionClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isoDate = (value: Date): IsoDate => value.toISOString().slice(0, 10) as IsoDate;
const dateOf = (value: string): Date => new Date(`${value}T00:00:00Z`);
const padded = (prefix: string, value: bigint) => `${prefix}-${String(value).padStart(6, '0')}`;
const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** Corta la transacción devolviendo un error de dominio (deshace lo escrito). */
class Rollback extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

const FILE_INCLUDE = { orders: { select: { purchaseOrderId: true } } } as const;
type FileRecord = Prisma.ImportFileGetPayload<{ include: typeof FILE_INCLUDE }>;

function fileFrom(row: FileRecord): ImportFile {
  return ImportFile.rehydrate({
    id: row.id,
    number: row.number,
    supplierId: row.supplierId,
    warehouseId: row.warehouseId,
    incoterm: row.incoterm as Incoterm | null,
    transportMode: row.transportMode as TransportMode,
    transportDocument: row.transportDocument,
    originCountry: row.originCountry,
    expectedArrival: row.expectedArrival === null ? null : isoDate(row.expectedArrival),
    status: row.status as ImportFileStatus,
    notes: row.notes,
    orderIds: row.orders.map((order) => order.purchaseOrderId),
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    createdBy: row.createdByUserId,
    createdAt: row.createdAt,
    version: row.version,
  });
}

const fileColumns = (p: ImportFileProps) => ({
  warehouseId: p.warehouseId,
  incoterm: p.incoterm,
  transportMode: p.transportMode,
  transportDocument: p.transportDocument,
  originCountry: p.originCountry,
  expectedArrival: p.expectedArrival === null ? null : dateOf(p.expectedArrival),
  status: p.status,
  notes: p.notes,
  cancelledAt: p.cancelledAt,
  cancelReason: p.cancelReason,
  version: p.version,
});

type DeclarationRecord = Prisma.CustomsDeclarationGetPayload<object>;

const declarationFrom = (row: DeclarationRecord): DeclarationProps => ({
  id: row.id,
  importFileId: row.importFileId,
  number: row.number,
  declaredOn: isoDate(row.declaredOn),
  customsAgentSupplierId: row.customsAgentSupplierId,
  exchangeRate: row.exchangeRate.toFixed(6),
  fobUsdCents: Number(row.fobUsdCents),
  freightUsdCents: Number(row.freightUsdCents),
  insuranceUsdCents: Number(row.insuranceUsdCents),
  adValoremCents: Number(row.adValoremCents),
  iscCents: Number(row.iscCents),
  igvCents: Number(row.igvCents),
  ipmCents: Number(row.ipmCents),
  perceptionCents: Number(row.perceptionCents),
  feesCents: Number(row.feesCents),
  otherCents: Number(row.otherCents),
  totalCents: Number(row.totalCents),
  status: row.status as 'registered' | 'paid',
  paidOn: row.paidOn === null ? null : isoDate(row.paidOn),
  companyBankAccountId: row.companyBankAccountId,
  operationNumber: row.operationNumber,
  paidBy: row.paidByUserId,
  createdBy: row.createdByUserId,
  createdAt: row.createdAt,
  version: row.version,
});

const costData = (cost: ImportCostProps) => ({
  id: cost.id,
  importFileId: cost.importFileId,
  concept: cost.concept,
  description: cost.description,
  supplierInvoiceId: cost.supplierInvoiceId,
  customsDeclarationId: cost.customsDeclarationId,
  currency: cost.currency,
  amountCents: BigInt(cost.amountCents),
  exchangeRate: cost.exchangeRate === null ? null : new Prisma.Decimal(cost.exchangeRate),
  amountPenCents: BigInt(cost.amountPenCents),
  basis: cost.basis,
  createdByUserId: cost.createdBy,
  createdAt: cost.createdAt,
});

@Injectable()
export class PrismaCustomsDirectory implements CustomsDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async supplier(id: string): Promise<SupplierRef | null> {
    if (!UUID.test(id)) return null;
    return this.prisma.supplier.findUnique({
      where: { id },
      select: { id: true, legalName: true, country: true, status: true },
    });
  }

  async ordersForFile(ids: readonly string[]): Promise<FileOrderRef[]> {
    const valid = ids.filter((id) => UUID.test(id));
    if (valid.length === 0) return [];
    const rows = await this.prisma.purchaseOrder.findMany({
      where: { id: { in: valid } },
      select: {
        id: true,
        number: true,
        supplierId: true,
        warehouseId: true,
        status: true,
        incoterm: true,
        importFileOrder: { select: { importFileId: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      supplierId: row.supplierId,
      warehouseId: row.warehouseId ?? '',
      status: row.status,
      incoterm: row.incoterm,
      importFileId: row.importFileOrder?.importFileId ?? null,
    }));
  }

  async companyBankAccount(id: string): Promise<CompanyAccountRef | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.companyBankAccount.findUnique({
      where: { id },
      select: { id: true, isActive: true, kind: true, currency: true },
    });
    return row === null
      ? null
      : { id: row.id, isActive: row.isActive, type: row.kind, currency: row.currency };
  }
}

@Injectable()
export class PrismaCustomsRepository implements CustomsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async nextFileNumber(): Promise<string> {
    const [row] = await this.prisma.$queryRaw<
      { value: bigint }[]
    >`SELECT nextval('import_file_number_seq') AS value`;
    return padded('IMP', row?.value ?? 0n);
  }

  async findFile(id: string): Promise<ImportFile | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.importFile.findUnique({ where: { id }, include: FILE_INCLUDE });
    return row === null ? null : fileFrom(row);
  }

  async createFile(file: ImportFile): Promise<'created' | 'order_taken'> {
    const p = file.toProps();
    try {
      await this.prisma.importFile.create({
        data: {
          id: p.id,
          number: p.number,
          supplierId: p.supplierId,
          createdByUserId: p.createdBy,
          createdAt: p.createdAt,
          ...fileColumns(p),
          orders: { create: p.orderIds.map((purchaseOrderId) => ({ purchaseOrderId })) },
        },
      });
      return 'created';
    } catch (error) {
      if (isUniqueViolation(error)) return 'order_taken';
      throw error;
    }
  }

  async saveFile(file: ImportFile, expectedVersion: number): Promise<boolean | 'order_taken'> {
    const p = file.toProps();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.importFile.updateMany({
          where: { id: p.id, version: expectedVersion },
          data: fileColumns(p),
        });
        if (updated.count === 0) return false;
        await tx.importFileOrder.deleteMany({ where: { importFileId: p.id } });
        if (p.orderIds.length > 0) {
          await tx.importFileOrder.createMany({
            data: p.orderIds.map((purchaseOrderId) => ({ importFileId: p.id, purchaseOrderId })),
          });
        }
        return true;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return 'order_taken';
      throw error;
    }
  }

  async hasPaidDeclaration(fileId: string): Promise<boolean> {
    return (
      (await this.prisma.customsDeclaration.count({ where: { importFileId: fileId, status: 'paid' } })) > 0
    );
  }

  async findDeclaration(id: string): Promise<DeclarationProps | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.customsDeclaration.findUnique({ where: { id } });
    return row === null ? null : declarationFrom(row);
  }

  async createDeclaration(
    d: DeclarationProps,
    dutyCost: ImportCostProps | null,
  ): Promise<'created' | 'duplicate'> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.customsDeclaration.create({
          data: {
            id: d.id,
            importFileId: d.importFileId,
            number: d.number,
            declaredOn: dateOf(d.declaredOn),
            customsAgentSupplierId: d.customsAgentSupplierId,
            exchangeRate: new Prisma.Decimal(d.exchangeRate),
            fobUsdCents: BigInt(d.fobUsdCents),
            freightUsdCents: BigInt(d.freightUsdCents),
            insuranceUsdCents: BigInt(d.insuranceUsdCents),
            adValoremCents: BigInt(d.adValoremCents),
            iscCents: BigInt(d.iscCents),
            igvCents: BigInt(d.igvCents),
            ipmCents: BigInt(d.ipmCents),
            perceptionCents: BigInt(d.perceptionCents),
            feesCents: BigInt(d.feesCents),
            otherCents: BigInt(d.otherCents),
            totalCents: BigInt(d.totalCents),
            createdByUserId: d.createdBy,
            createdAt: d.createdAt,
          },
        });
        if (dutyCost !== null) await tx.importCost.create({ data: costData(dutyCost) });
      });
      return 'created';
    } catch (error) {
      if (isUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async deleteDeclaration(id: string): Promise<DeleteDeclarationOutcome> {
    if (!UUID.test(id)) return 'not_found';
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM customs_declarations WHERE id = ${id}::uuid FOR UPDATE`;
      if (row === undefined) return 'not_found';
      if (row.status === 'paid') return 'paid';
      const liquidated = await tx.importCost.count({
        where: { customsDeclarationId: id, liquidationId: { not: null } },
      });
      if (liquidated > 0) return 'liquidated';
      await tx.importCost.deleteMany({ where: { customsDeclarationId: id } });
      await tx.customsDeclaration.delete({ where: { id } });
      return 'deleted';
    });
  }

  async saveDeclaration(d: DeclarationProps, expectedVersion: number): Promise<boolean> {
    const updated = await this.prisma.customsDeclaration.updateMany({
      where: { id: d.id, version: expectedVersion, status: 'registered' },
      data: {
        status: d.status,
        paidOn: d.paidOn === null ? null : dateOf(d.paidOn),
        companyBankAccountId: d.companyBankAccountId,
        operationNumber: d.operationNumber,
        paidByUserId: d.paidBy,
        version: d.version,
      },
    });
    return updated.count === 1;
  }

  async addInvoiceCost(
    invoiceId: string,
    build: (
      invoice: CostInvoiceRef & { readonly supplierId: string },
    ) => Result<ImportCostProps, DomainError>,
  ): Promise<Result<ImportCostProps, DomainError> | null> {
    if (!UUID.test(invoiceId)) return null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        // La factura bloqueada serializa los gastos que se toman de ella en todos los expedientes.
        const [row] = await tx.$queryRaw<
          {
            id: string;
            supplier_id: string;
            series: string;
            number: string;
            status: string;
            approval_status: string | null;
            currency: string;
            exchange_rate: Prisma.Decimal | null;
            base: bigint;
          }[]
        >`
          SELECT id, supplier_id, series, number, status::text AS status, approval_status, currency,
                 exchange_rate, (taxable_base_cents + non_taxable_cents)::bigint AS base
            FROM supplier_invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
        if (row === undefined) return null;
        const [used] = await tx.$queryRaw<{ cents: bigint }[]>`
          SELECT COALESCE(SUM(c.amount_cents), 0)::bigint AS cents
            FROM import_costs c JOIN import_files f ON f.id = c.import_file_id
           WHERE c.supplier_invoice_id = ${invoiceId}::uuid AND f.status <> 'cancelled'`;
        const cost = build({
          id: row.id,
          supplierId: row.supplier_id,
          number: `${row.series}-${row.number}`,
          status: row.status,
          approval: row.approval_status,
          currency: row.currency === 'USD' ? 'USD' : 'PEN',
          exchangeRate: row.exchange_rate?.toFixed(6) ?? null,
          costBaseCents: Number(row.base),
          usedCents: Number(used?.cents ?? 0n),
        });
        if (!cost.ok) throw new Rollback(cost.error);
        await tx.importCost.create({ data: costData(cost.value) });
        return cost;
      });
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      throw error;
    }
  }

  async removeCost(fileId: string, costId: string): Promise<RemoveCostOutcome> {
    if (!UUID.test(fileId) || !UUID.test(costId)) return 'not_found';
    const cost = await this.prisma.importCost.findFirst({
      where: { id: costId, importFileId: fileId },
      select: { liquidationId: true, customsDeclarationId: true },
    });
    if (cost === null) return 'not_found';
    if (cost.liquidationId !== null) return 'liquidated';
    if (cost.customsDeclarationId !== null) return 'from_declaration';
    const deleted = await this.prisma.importCost.deleteMany({ where: { id: costId, liquidationId: null } });
    return deleted.count === 1 ? 'removed' : 'liquidated';
  }
}

interface ReceivedRow {
  variant_id: string;
  sku: string;
  quantity: Prisma.Decimal;
  value_cents: Prisma.Decimal;
  weight_grams: number | null;
}

@Injectable()
export class PrismaLandedCostLiquidator implements LandedCostLiquidator {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PrismaStockLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async liquidate(input: {
    readonly fileId: string;
    readonly expectedVersion: number;
    readonly staff: { readonly userId: string; readonly name: string };
    readonly now: Date;
  }): Promise<Result<LiquidationRef, DomainError>> {
    if (!UUID.test(input.fileId)) {
      return err(
        DomainError.notFound('customs.file_not_found', 'No encontramos ese expediente de importación'),
      );
    }
    try {
      return ok(await this.prisma.$transaction((tx) => this.liquidateIn(tx, input), { timeout: 30_000 }));
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      throw error;
    }
  }

  private async liquidateIn(
    tx: Tx,
    input: {
      readonly fileId: string;
      readonly expectedVersion: number;
      readonly staff: { readonly userId: string; readonly name: string };
      readonly now: Date;
    },
  ): Promise<LiquidationRef> {
    // 1. Expediente bloqueado (orden: expediente → gastos → libro de stock).
    await tx.$queryRaw`SELECT id FROM import_files WHERE id = ${input.fileId}::uuid FOR UPDATE`;
    const row = await tx.importFile.findUnique({ where: { id: input.fileId }, include: FILE_INCLUDE });
    if (row === null) {
      throw new Rollback(DomainError.notFound('customs.file_not_found', 'No encontramos ese expediente'));
    }
    const file = fileFrom(row);
    if (file.version !== input.expectedVersion) {
      throw new Rollback(
        DomainError.conflict(
          'customs.version_mismatch',
          'El expediente cambió desde que lo abriste; recárgalo',
        ),
      );
    }
    const props = file.toProps();
    const marked = file.markLiquidated();
    if (!marked.ok) throw new Rollback(marked.error);

    // 2. Lo recibido ya no cambia: todas las OC recibidas o cerradas.
    const orders = await tx.purchaseOrder.findMany({
      where: { id: { in: [...props.orderIds] } },
      select: { number: true, status: true },
    });
    const open = orders.filter((order) => !ORDER_STATUSES_CLOSED.has(order.status));
    if (open.length > 0) {
      throw new Rollback(
        DomainError.businessRule(
          'customs.orders_not_received',
          'Todas las órdenes del expediente deben estar recibidas o cerradas',
          { orders: open.map((order) => order.number) },
        ),
      );
    }
    const received = await tx.$queryRaw<ReceivedRow[]>`
      SELECT grl.variant_id, v.sku, SUM(grl.quantity_accepted * pol.uom_factor) AS quantity,
             SUM(grl.quantity_accepted * grl.unit_cost * 100) AS value_cents, v.weight_grams
        FROM goods_receipt_lines grl
        JOIN goods_receipts gr ON gr.id = grl.goods_receipt_id
        JOIN purchase_order_lines pol ON pol.id = grl.purchase_order_line_id
        JOIN variants v ON v.id = grl.variant_id
       WHERE gr.purchase_order_id = ANY(${[...props.orderIds]}::uuid[]) AND grl.quantity_accepted > 0
       GROUP BY grl.variant_id, v.sku, v.weight_grams
       ORDER BY v.sku`;
    const costs = await tx.$queryRaw<
      { id: string; amount_pen_cents: bigint; basis: string; concept: string }[]
    >`
      SELECT id, amount_pen_cents, basis, concept FROM import_costs
       WHERE import_file_id = ${input.fileId}::uuid AND liquidation_id IS NULL
       ORDER BY created_at, id FOR UPDATE`;
    const allocated = allocateCosts(
      received.map((line) => ({
        variantId: line.variant_id,
        sku: line.sku,
        quantity: Math.round(Number(line.quantity)),
        valueCents: Math.round(Number(line.value_cents)),
        unitWeightGrams: line.weight_grams,
      })),
      costs.map((cost) => ({
        id: cost.id,
        amountPenCents: Number(cost.amount_pen_cents),
        basis: cost.basis as AllocationBasis,
      })),
    );
    if (!allocated.ok) throw new Rollback(allocated.error);
    const lines = allocated.value;

    // 3. Revaloración del costo (lo que sigue en stock sube; lo vendido es costo de ventas).
    const location = await tx.location.findFirst({
      where: { warehouseId: props.warehouseId, isDefault: true, isActive: true },
      select: { id: true },
    });
    if (location === null) {
      throw new Rollback(
        DomainError.businessRule('customs.no_default_location', 'El almacén no tiene ubicación por defecto'),
      );
    }
    const [liqSequence] = await tx.$queryRaw<{ value: bigint }[]>`
      SELECT nextval('import_liquidation_number_seq') AS value`;
    const number = padded('LIQ', liqSequence?.value ?? 0n);
    const sequence = (await tx.importLiquidation.count({ where: { importFileId: input.fileId } })) + 1;
    const [docSequence] = await tx.$queryRaw<{ value: bigint }[]>`
      SELECT nextval('inventory_document_number_seq') AS value`;
    const toRevalue = lines.filter((line) => line.allocatedCents > 0);
    const lineIds = toRevalue.map(() => this.ids.next());
    const document = InventoryDocument.create({
      id: this.ids.next(),
      number: padded('INV', docSequence?.value ?? 0n),
      type: 'cost_revaluation',
      warehouseId: props.warehouseId,
      reason: `Liquidación ${number} del expediente ${props.number}`,
      reference: props.number,
      occurredAt: input.now,
      createdBy: input.staff,
      now: input.now,
      lineIds,
      lines: toRevalue.map((line) => ({
        variantId: line.variantId,
        locationId: location.id,
        quantity: line.quantity,
        valueCents: line.allocatedCents,
      })),
    });
    if (!document.ok) throw new Rollback(document.error);
    const posted = await this.ledger.postIn(tx, document.value, null, input.staff, input.now);
    if (!posted.ok) throw new Rollback(posted.error);
    const toInventory = new Map(
      posted.value.map((movement) => [movement.variantId, movement.totalCostCents]),
    );

    // 4. Liquidación inmutable, gastos liquidados y expediente.
    const liquidationId = this.ids.next();
    const totals = lines.reduce(
      (sum, line) => {
        const inventory = toInventory.get(line.variantId) ?? 0;
        return {
          total: sum.total + line.allocatedCents,
          inventory: sum.inventory + inventory,
        };
      },
      { total: 0, inventory: 0 },
    );
    await tx.importLiquidation.create({
      data: {
        id: liquidationId,
        number,
        importFileId: input.fileId,
        sequence,
        inventoryDocumentId: document.value.snapshot().id,
        totalCents: BigInt(totals.total),
        inventoryCents: BigInt(totals.inventory),
        costOfSalesCents: BigInt(totals.total - totals.inventory),
        createdByUserId: input.staff.userId,
        createdAt: input.now,
        lines: {
          create: lines.map((line) => {
            const inventory = toInventory.get(line.variantId) ?? 0;
            return {
              id: this.ids.next(),
              variantId: line.variantId,
              quantity: line.quantity,
              valueCents: BigInt(line.valueCents),
              weightGrams: line.weightGrams === null ? null : BigInt(line.weightGrams),
              allocatedCents: BigInt(line.allocatedCents),
              inventoryCents: BigInt(inventory),
              costOfSalesCents: BigInt(line.allocatedCents - inventory),
              allocations: line.allocations.map((item) => ({ costId: item.costId, cents: item.cents })),
            };
          }),
        },
      },
    });
    await tx.importCost.updateMany({
      where: { id: { in: costs.map((cost) => cost.id) }, liquidationId: null },
      data: { liquidationId },
    });
    const updated = await tx.importFile.updateMany({
      where: { id: input.fileId, version: input.expectedVersion },
      data: { status: 'liquidated', version: file.version },
    });
    if (updated.count === 0) {
      throw new Rollback(DomainError.conflict('customs.version_mismatch', 'El expediente cambió a la vez'));
    }
    return {
      id: liquidationId,
      number,
      sequence,
      inventoryDocumentId: document.value.snapshot().id,
      totalCents: totals.total,
      inventoryCents: totals.inventory,
      costOfSalesCents: totals.total - totals.inventory,
    };
  }
}

/** Conceptos que la lectura del expediente muestra en español. */
export const CONCEPT_LABELS: Record<CostConcept, string> = {
  freight: 'Flete',
  insurance: 'Seguro',
  customs_duties: 'Derechos y tasas de aduana',
  customs_agent: 'Agente de aduanas',
  storage: 'Almacén aduanero',
  local_transport: 'Transporte local',
  other: 'Otros',
};

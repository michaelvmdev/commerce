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
import { type StockChange } from '../../application/integration-events';
import {
  InventoryDocument,
  type InventoryDocumentLine,
  type InventoryDocumentProps,
  type StaffRef,
  type StockStatus,
} from '../../domain/inventory-document';
import { type BalanceKey, balanceKey, planPosting } from '../../domain/posting';
import {
  type ConfirmOutcome,
  type InventoryDocumentRepository,
  type ReservationStore,
  type ReserveOutcome,
  type StockLedger,
  type WarehouseInfo,
  type WarehouseRepository,
} from '../../domain/repositories';
import {
  planConfirmation,
  planRelease,
  planReservation,
  RESERVATION_TTL_MS,
  type RequestedLine,
  type ReservationLine,
  type ReservationStatus,
} from '../../domain/reservations';
import { type LocationKind, type NewWarehouse, type WarehouseSettings } from '../../domain/warehouse';
import {
  addNetworkReserved,
  centsToSoles,
  ensureSummaries,
  lockSummaries,
  publishStockChanges,
  refreshOnlineAvailable,
  solesToCents,
  sortedUnique,
} from './stock-summaries';

type Tx = Prisma.TransactionClient;

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

// ─── Almacenes ───────────────────────────────────────────────────────────────

@Injectable()
export class PrismaWarehouseRepository implements WarehouseRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async findById(id: string): Promise<WarehouseInfo | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.warehouse.findUnique({
      where: { id },
      include: { locations: { where: { isActive: true }, orderBy: { code: 'asc' } } },
    });
    if (row === null) return null;
    const defaultLocation = row.locations.find((location) => location.isDefault) ?? row.locations[0];
    if (defaultLocation === undefined) return null;
    return {
      id: row.id,
      code: row.code,
      isActive: row.isActive,
      defaultLocationId: defaultLocation.id,
      locationIds: row.locations.map((location) => location.id),
    };
  }

  async create(
    id: string,
    input: NewWarehouse,
    locationIds: { general: string; quarantine: string },
  ): Promise<Result<void, DomainError>> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.warehouse.create({
          data: {
            id,
            code: input.code,
            name: input.name,
            kind: input.kind,
            ubigeoCode: input.ubigeoCode,
            address: input.address,
            sellsOnline: input.sellsOnline,
            onlineBufferUnits: input.onlineBufferUnits,
            priority: input.priority,
            isActive: input.isActive,
          },
        });
        await tx.location.createMany({
          data: [
            {
              id: locationIds.general,
              warehouseId: id,
              code: 'GENERAL',
              name: 'Ubicación general',
              kind: 'storage',
              isDefault: true,
            },
            {
              id: locationIds.quarantine,
              warehouseId: id,
              code: 'CUARENTENA',
              name: 'Cuarentena',
              kind: 'quarantine',
            },
          ],
        });
      });
      return ok(undefined);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return err(
          DomainError.conflict('inventory.warehouse_code_taken', 'Ya existe un almacén con ese código'),
        );
      }
      throw error;
    }
  }

  async update(id: string, settings: WarehouseSettings, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.warehouse.findUniqueOrThrow({ where: { id } });
      await tx.warehouse.update({
        where: { id },
        data: {
          name: settings.name,
          ubigeoCode: settings.ubigeoCode,
          address: settings.address,
          sellsOnline: settings.sellsOnline,
          onlineBufferUnits: settings.onlineBufferUnits,
          priority: settings.priority,
          isActive: settings.isActive,
        },
      });
      const affectsOnline =
        before.sellsOnline !== settings.sellsOnline ||
        before.isActive !== settings.isActive ||
        before.onlineBufferUnits !== settings.onlineBufferUnits;
      if (!affectsOnline) return;
      const rows = await tx.warehouseStock.findMany({
        where: { warehouseId: id },
        select: { variantId: true },
      });
      const variantIds = sortedUnique(rows.map((row) => row.variantId));
      await lockSummaries(tx, variantIds);
      const changes = await refreshOnlineAvailable(tx, variantIds);
      await publishStockChanges(tx, changes, this.ids, now);
    });
  }

  async addLocation(input: {
    id: string;
    warehouseId: string;
    code: string;
    name: string | null;
    kind: LocationKind;
  }): Promise<Result<void, DomainError>> {
    try {
      await this.prisma.location.create({ data: { ...input } });
      return ok(undefined);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return err(
          DomainError.conflict(
            'inventory.location_code_taken',
            'Ese almacén ya tiene una ubicación con ese código',
          ),
        );
      }
      throw error;
    }
  }
}

// ─── Documentos ──────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const documentInclude = {
  lines: { orderBy: { id: 'asc' } },
} satisfies Prisma.InventoryDocumentInclude;
type DocumentRow = Prisma.InventoryDocumentGetPayload<{ include: typeof documentInclude }>;

async function staffNames(
  tx: Tx | PrismaService,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const users = await tx.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, fullName: true },
  });
  return new Map(users.map((user) => [user.id, user.fullName]));
}

function toDocument(row: DocumentRow, names: ReadonlyMap<string, string>): InventoryDocument {
  const staff = (id: string | null): StaffRef | null =>
    id === null ? null : { userId: id, name: names.get(id) ?? '—' };
  return InventoryDocument.rehydrate({
    id: row.id,
    number: row.number,
    type: row.type as InventoryDocumentProps['type'],
    status: row.status === 'draft' ? 'pending_approval' : row.status,
    warehouseId: row.warehouseId ?? '',
    reasonCode: row.reasonCode,
    notes: row.notes,
    reference: row.reference,
    occurredAt: row.occurredAt,
    createdBy: staff(row.createdByUserId) ?? { userId: '', name: '—' },
    createdAt: row.createdAt,
    approvalRequestId: row.approvalRequestId,
    postedAt: row.postedAt,
    postedBy: staff(row.postedByUserId),
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    lines: row.lines.map((line): InventoryDocumentLine => ({
      id: line.id,
      variantId: line.variantId,
      locationId: line.locationId ?? '',
      direction: line.direction ?? (line.toStatus !== null ? 'in' : 'out'),
      quantity: Number(line.quantity),
      fromStatus: line.fromStatus,
      toStatus: line.toStatus,
      unitCostCents: solesToCents(line.unitCost),
    })),
    version: row.version,
  });
}

async function writeDocument(
  tx: Tx,
  document: InventoryDocument,
  expectedVersion: number | null,
): Promise<void> {
  const s = document.snapshot();
  const data = {
    status: s.status,
    approvalRequestId: s.approvalRequestId,
    postedAt: s.postedAt,
    postedByUserId: s.postedBy?.userId ?? null,
    cancelledAt: s.cancelledAt,
    cancelReason: s.cancelReason,
    version: s.version,
  };
  if (expectedVersion === null) {
    await tx.inventoryDocument.create({
      data: {
        id: s.id,
        number: s.number,
        type: s.type,
        warehouseId: s.warehouseId,
        reasonCode: s.reasonCode,
        notes: s.notes,
        reference: s.reference,
        occurredAt: s.occurredAt,
        createdByUserId: s.createdBy.userId,
        createdAt: s.createdAt,
        ...data,
      },
    });
    await tx.inventoryDocumentLine.createMany({
      data: s.lines.map((line) => ({
        id: line.id,
        documentId: s.id,
        variantId: line.variantId,
        locationId: line.locationId,
        fromStatus: line.fromStatus,
        toStatus: line.toStatus,
        quantity: new Prisma.Decimal(line.quantity),
        unitCost: line.unitCostCents === null ? null : centsToSoles(line.unitCostCents),
        direction: line.direction,
      })),
    });
    return;
  }
  const updated = await tx.inventoryDocument.updateMany({
    where: { id: s.id, version: expectedVersion },
    data,
  });
  if (updated.count === 0) throw new ConcurrencyConflictError('InventoryDocument', s.id);
}

@Injectable()
export class PrismaInventoryDocumentRepository implements InventoryDocumentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async nextNumber(): Promise<string> {
    const [row] = await this.prisma.$queryRaw<
      { value: bigint }[]
    >`SELECT nextval('inventory_document_number_seq') AS value`;
    return `INV-${String(row?.value ?? 0).padStart(6, '0')}`;
  }

  async findById(id: string): Promise<InventoryDocument | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.inventoryDocument.findUnique({ where: { id }, include: documentInclude });
    if (row === null) return null;
    return toDocument(row, await staffNames(this.prisma, [row.createdByUserId, row.postedByUserId]));
  }

  async variantsWithMovements(warehouseId: string, variantIds: readonly string[]): Promise<string[]> {
    const rows = await this.prisma.stockMovement.findMany({
      where: { warehouseId, variantId: { in: [...variantIds] } },
      distinct: ['variantId'],
      select: { variantId: true },
    });
    return rows.map((row) => row.variantId).sort();
  }

  async existingVariants(variantIds: readonly string[]): Promise<string[]> {
    const valid = variantIds.filter((id) => UUID.test(id));
    const rows = await this.prisma.variant.findMany({
      where: { id: { in: valid }, status: { not: 'archived' } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async averageCosts(variantIds: readonly string[]): Promise<ReadonlyMap<string, number | null>> {
    const rows = await this.prisma.stockValuation.findMany({ where: { variantId: { in: [...variantIds] } } });
    return new Map(
      rows.map((row) => [
        row.variantId,
        Number(row.quantity) === 0 ? null : Number(row.totalValueCents) / Number(row.quantity),
      ]),
    );
  }

  async save(document: InventoryDocument, expectedVersion: number | null): Promise<void> {
    await this.prisma.$transaction((tx) => writeDocument(tx, document, expectedVersion));
  }
}

// ─── Libro de stock ──────────────────────────────────────────────────────────

@Injectable()
export class PrismaStockLedger implements StockLedger {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async post(
    document: InventoryDocument,
    expectedVersion: number | null,
    postedBy: StaffRef,
    now: Date,
  ): Promise<Result<void, DomainError>> {
    const props = document.snapshot();
    const variantIds = sortedUnique(props.lines.map((line) => line.variantId));
    const locationIds = sortedUnique(props.lines.map((line) => line.locationId));
    return this.prisma.$transaction(async (tx) => {
      // 1. Bloqueos: valorización por SKU (serializa todo lo que mueve ese SKU) y saldos.
      await tx.$executeRaw`
        INSERT INTO stock_valuations (variant_id)
        SELECT unnest(${variantIds}::uuid[]) ON CONFLICT (variant_id) DO NOTHING`;
      const valuationRows = await tx.$queryRaw<
        { variant_id: string; quantity: Prisma.Decimal; total_value_cents: bigint }[]
      >`
        SELECT variant_id, quantity, total_value_cents FROM stock_valuations
        WHERE variant_id = ANY(${variantIds}::uuid[]) ORDER BY variant_id FOR UPDATE`;
      const balanceRows = await tx.$queryRaw<
        { variant_id: string; location_id: string; status: StockStatus; quantity: Prisma.Decimal }[]
      >`
        SELECT variant_id, location_id, status, quantity FROM stock_balances
        WHERE variant_id = ANY(${variantIds}::uuid[]) AND location_id = ANY(${locationIds}::uuid[])
          AND lot_id IS NULL
        ORDER BY variant_id, location_id, status FOR UPDATE`;
      const valuations = new Map(
        valuationRows.map((row) => [
          row.variant_id,
          { quantity: Number(row.quantity), valueCents: Number(row.total_value_cents) },
        ]),
      );
      const balances = new Map(
        balanceRows.map((row) => [
          balanceKey({ variantId: row.variant_id, locationId: row.location_id, status: row.status }),
          Number(row.quantity),
        ]),
      );

      // 2. Plan del dominio (sin stock suficiente o sin costo: no se escribe nada).
      const plan = planPosting(props, {
        valuation: (variantId) => valuations.get(variantId) ?? { quantity: 0, valueCents: 0 },
        balance: (key: BalanceKey) => balances.get(balanceKey(key)) ?? 0,
      });
      if (!plan.ok) return plan;
      const posted = document.markPosted(postedBy, now);
      if (!posted.ok) return posted;

      // 3. Documento, ledger inmutable, saldos, valorización y resumen por almacén.
      await writeDocument(tx, document, expectedVersion);
      await tx.stockMovement.createMany({
        data: plan.value.movements.map((movement) => ({
          id: this.ids.next(),
          documentId: props.id,
          documentLineId: movement.lineId,
          variantId: movement.variantId,
          warehouseId: props.warehouseId,
          locationId: movement.locationId,
          direction: movement.direction,
          quantity: new Prisma.Decimal(movement.quantity),
          fromStatus: movement.fromStatus,
          toStatus: movement.toStatus,
          unitCost: centsToSoles(movement.unitCostCents),
          totalCostCents: BigInt(movement.totalCostCents),
          balanceQuantityAfter: new Prisma.Decimal(movement.balanceQuantityAfter),
          averageCostAfter: centsToSoles(movement.averageCostAfterCents),
          sunatOperationType: movement.sunatOperationType,
          occurredAt: props.occurredAt,
          createdByUserId: postedBy.userId,
          createdAt: now,
        })),
      });
      for (const balance of plan.value.balances.values()) {
        await tx.$executeRaw`
          INSERT INTO stock_balances (id, variant_id, warehouse_id, location_id, status, quantity)
          VALUES (${this.ids.next()}::uuid, ${balance.variantId}::uuid, ${props.warehouseId}::uuid,
                  ${balance.locationId}::uuid, ${balance.status}::stock_status, ${balance.quantity})
          ON CONFLICT (variant_id, location_id, status) WHERE lot_id IS NULL
          DO UPDATE SET quantity = EXCLUDED.quantity, version = stock_balances.version + 1, updated_at = now()`;
      }
      for (const [variantId, valuation] of plan.value.valuations) {
        await tx.stockValuation.update({
          where: { variantId },
          data: {
            quantity: new Prisma.Decimal(valuation.quantity),
            totalValueCents: BigInt(valuation.valueCents),
            averageUnitCost: centsToSoles(
              valuation.quantity === 0 ? 0 : valuation.valueCents / valuation.quantity,
            ),
            version: { increment: 1 },
          },
        });
      }
      await tx.$executeRaw`
        INSERT INTO warehouse_stocks (variant_id, warehouse_id, on_hand, blocked)
        SELECT b.variant_id, b.warehouse_id, SUM(b.quantity),
               SUM(CASE WHEN b.status = 'available' THEN 0 ELSE b.quantity END)
        FROM stock_balances b
        WHERE b.warehouse_id = ${props.warehouseId}::uuid AND b.variant_id = ANY(${variantIds}::uuid[])
        GROUP BY b.variant_id, b.warehouse_id
        ON CONFLICT (variant_id, warehouse_id) DO UPDATE
          SET on_hand = EXCLUDED.on_hand, blocked = EXCLUDED.blocked,
              version = warehouse_stocks.version + 1, updated_at = now()`;

      // 4. Disponible online y `StockUpdated` para la tienda.
      await ensureSummaries(tx, variantIds);
      await lockSummaries(tx, variantIds);
      const changes = await refreshOnlineAvailable(tx, variantIds);
      await publishStockChanges(tx, changes, this.ids, now);
      return ok(undefined);
    });
  }
}

// ─── Reservas ────────────────────────────────────────────────────────────────

interface ReservationRow {
  id: string;
  external_order_line_id: string;
  variant_id: string;
  quantity: Prisma.Decimal;
  status: ReservationStatus;
  expires_at: Date | null;
}

const toLine = (row: ReservationRow): ReservationLine => ({
  id: row.id,
  orderLineId: row.external_order_line_id,
  variantId: row.variant_id,
  quantity: Number(row.quantity),
  status: row.status,
  expiresAt: row.expires_at,
});

const sumByVariant = (
  lines: readonly { variantId: string; quantity: number }[],
  sign = 1,
): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const line of lines)
    totals.set(line.variantId, (totals.get(line.variantId) ?? 0) + sign * line.quantity);
  return totals;
};

const CHANNEL = 'ecommerce';

@Injectable()
export class PrismaReservationStore implements ReservationStore {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  private async lockOrder(tx: Tx, orderId: string): Promise<ReservationLine[]> {
    const rows = await tx.$queryRaw<ReservationRow[]>`
      SELECT id, external_order_line_id, variant_id, quantity, status, expires_at
      FROM stock_reservations
      WHERE channel = ${CHANNEL} AND external_order_id = ${orderId}
      ORDER BY external_order_line_id FOR UPDATE`;
    return rows.map(toLine);
  }

  async reserve(input: {
    orderId: string;
    channel: 'ecommerce';
    lines: readonly RequestedLine[];
    now: Date;
  }): Promise<Result<ReserveOutcome, DomainError>> {
    const expiresAt = new Date(input.now.getTime() + RESERVATION_TTL_MS);
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.lockOrder(tx, input.orderId);
      const plan = planReservation(existing, input.lines);
      if (!plan.ok) return plan;
      const variantIds = sortedUnique(plan.value.demand.keys());
      await ensureSummaries(tx, variantIds);
      const summaries = await lockSummaries(tx, variantIds);
      const short = variantIds
        .map((variantId) => {
          const summary = summaries.get(variantId);
          const available =
            summary === undefined ? 0 : Math.max(0, summary.onlineAvailable - summary.networkReserved);
          return {
            variantId,
            requested: plan.value.demand.get(variantId) ?? 0,
            available: Math.floor(available),
          };
        })
        .filter((line) => line.available < line.requested);
      if (short.length > 0) return ok({ kind: 'insufficient_stock' as const, lines: short });

      const changes = await addNetworkReserved(tx, plan.value.demand);
      for (const line of plan.value.toHold) {
        await tx.$executeRaw`
          INSERT INTO stock_reservations
            (id, variant_id, quantity, status, channel, external_order_id, external_order_line_id, expires_at)
          VALUES (${this.ids.next()}::uuid, ${line.variantId}::uuid, ${line.quantity}, 'soft', ${CHANNEL},
                  ${input.orderId}, ${line.orderLineId}, ${expiresAt})
          ON CONFLICT (channel, external_order_line_id) DO UPDATE
            SET status = 'soft', expires_at = EXCLUDED.expires_at, released_at = NULL,
                release_reason = NULL, updated_at = now()`;
      }
      const refresh = plan.value.toRefresh.map((line) => line.id);
      if (refresh.length > 0) {
        await tx.stockReservation.updateMany({ where: { id: { in: refresh } }, data: { expiresAt } });
      }
      await publishStockChanges(tx, changes, this.ids, input.now);
      return ok({ kind: 'reserved' as const, expiresAt, lines: await this.lockOrder(tx, input.orderId) });
    });
  }

  async confirm(orderId: string, now: Date): Promise<ConfirmOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const plan = planConfirmation(await this.lockOrder(tx, orderId));
      if (plan.toConfirm.length === 0 && plan.toRehold.length === 0)
        return { kind: 'nothing_to_do' as const };
      if (plan.toConfirm.length > 0) {
        await tx.stockReservation.updateMany({
          where: { id: { in: plan.toConfirm.map((line) => line.id) } },
          data: { status: 'confirmed', confirmedAt: now, expiresAt: null },
        });
      }
      // El pago llegó con la reserva vencida: se vuelve a tomar si aún hay stock.
      const shortages: { variantId: string; quantity: number }[] = [];
      const variantIds = sortedUnique(plan.toRehold.map((line) => line.variantId));
      await ensureSummaries(tx, variantIds);
      const summaries = await lockSummaries(tx, variantIds);
      const taken = new Map<string, number>();
      for (const line of plan.toRehold) {
        const summary = summaries.get(line.variantId);
        const free =
          summary === undefined
            ? 0
            : summary.onlineAvailable - summary.networkReserved - (taken.get(line.variantId) ?? 0);
        if (free >= line.quantity) {
          taken.set(line.variantId, (taken.get(line.variantId) ?? 0) + line.quantity);
          await tx.stockReservation.update({
            where: { id: line.id },
            data: {
              status: 'confirmed',
              confirmedAt: now,
              expiresAt: null,
              releasedAt: null,
              releaseReason: null,
            },
          });
        } else {
          shortages.push({ variantId: line.variantId, quantity: line.quantity });
          await tx.stockReservation.update({
            where: { id: line.id },
            data: { releaseReason: 'paid_without_stock' },
          });
        }
      }
      const changes = await addNetworkReserved(tx, taken);
      await publishStockChanges(tx, changes, this.ids, now);
      return { kind: 'confirmed' as const, shortages };
    });
  }

  async release(orderId: string, _reason: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const lines = planRelease(await this.lockOrder(tx, orderId));
      if (lines.length === 0) return false;
      await this.free(tx, lines, 'released', 'order_cancelled', now);
      return true;
    });
  }

  async expireDue(now: Date, limit: number): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<ReservationRow[]>`
        SELECT id, external_order_line_id, variant_id, quantity, status, expires_at
        FROM stock_reservations
        WHERE status = 'soft' AND expires_at <= ${now}
        ORDER BY expires_at LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return 0;
      await this.free(tx, rows.map(toLine), 'expired', 'payment_timeout', now);
      return rows.length;
    });
  }

  private async free(
    tx: Tx,
    lines: readonly ReservationLine[],
    status: 'released' | 'expired',
    reason: string,
    now: Date,
  ): Promise<void> {
    const deltas = sumByVariant(lines, -1);
    await lockSummaries(tx, sortedUnique(deltas.keys()));
    const changes: StockChange[] = await addNetworkReserved(tx, deltas);
    await tx.stockReservation.updateMany({
      where: { id: { in: lines.map((line) => line.id) } },
      data: {
        status,
        releasedAt: now,
        releaseReason: reason,
        expiresAt: status === 'expired' ? undefined : null,
      },
    });
    await publishStockChanges(tx, changes, this.ids, now);
  }
}

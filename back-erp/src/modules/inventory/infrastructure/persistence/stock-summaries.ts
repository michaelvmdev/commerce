import { type IdGenerator } from '@commerce/kernel';
import { Prisma } from '../../../../generated/prisma/client';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { stockUpdatedOutbox, type StockChange } from '../../application/integration-events';
import { sellableOnline } from '../../domain/availability';

type Tx = Prisma.TransactionClient;

export const sortedUnique = (values: Iterable<string>): string[] => [...new Set(values)].sort();

/** Céntimos (con decimales) → soles con 6 decimales para las columnas `unit_cost`/`average_unit_cost`. */
export const centsToSoles = (cents: number): Prisma.Decimal => new Prisma.Decimal((cents / 100).toFixed(6));
export const solesToCents = (soles: Prisma.Decimal | null): number | null =>
  soles === null ? null : Number(soles.mul(100).toFixed(4));

/** Crea las filas de resumen que falten (solo para SKUs existentes) para poder bloquearlas. */
export async function ensureSummaries(tx: Tx, variantIds: readonly string[]): Promise<void> {
  if (variantIds.length === 0) return;
  await tx.$executeRaw`
    INSERT INTO stock_summaries (variant_id)
    SELECT v.id FROM variants v WHERE v.id = ANY(${variantIds}::uuid[])
    ON CONFLICT (variant_id) DO NOTHING`;
}

export interface LockedSummary {
  readonly variantId: string;
  readonly onlineAvailable: number;
  readonly networkReserved: number;
}

/** Bloquea los resúmenes en orden de SKU (doc 13 §5: siempre el mismo orden, sin deadlocks). */
export async function lockSummaries(
  tx: Tx,
  variantIds: readonly string[],
): Promise<Map<string, LockedSummary>> {
  if (variantIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    { variant_id: string; online_available: Prisma.Decimal; network_reserved: Prisma.Decimal }[]
  >`
    SELECT variant_id, online_available, network_reserved FROM stock_summaries
    WHERE variant_id = ANY(${variantIds}::uuid[])
    ORDER BY variant_id
    FOR UPDATE`;
  return new Map(
    rows.map((row) => [
      row.variant_id,
      {
        variantId: row.variant_id,
        onlineAvailable: Number(row.online_available),
        networkReserved: Number(row.network_reserved),
      },
    ]),
  );
}

interface SummaryRow {
  variant_id: string;
  online_available: Prisma.Decimal;
  network_reserved: Prisma.Decimal;
  version: bigint;
}

const toChange = (row: SummaryRow): StockChange => ({
  variantId: row.variant_id,
  sellable: Math.floor(sellableOnline(Number(row.online_available), Number(row.network_reserved))),
  version: Number(row.version),
});

/**
 * Recalcula el disponible online de esos SKUs desde `warehouse_stocks` (almacenes activos que
 * venden online, menos colchón), sube la versión y devuelve los cambios para `StockUpdated`.
 */
export async function refreshOnlineAvailable(tx: Tx, variantIds: readonly string[]): Promise<StockChange[]> {
  if (variantIds.length === 0) return [];
  await ensureSummaries(tx, variantIds);
  const rows = await tx.$queryRaw<SummaryRow[]>`
    UPDATE stock_summaries s
    SET online_available = COALESCE((
          SELECT SUM(GREATEST(0, ws.on_hand - ws.blocked - ws.reserved - w.online_buffer_units))
          FROM warehouse_stocks ws
          JOIN warehouses w ON w.id = ws.warehouse_id
          WHERE ws.variant_id = s.variant_id AND w.is_active AND w.sells_online
        ), 0),
        version = s.version + 1,
        updated_at = now()
    WHERE s.variant_id = ANY(${variantIds}::uuid[])
    RETURNING s.variant_id, s.online_available, s.network_reserved, s.version`;
  return rows.map(toChange);
}

/** Suma (o resta) reservas de red y sube la versión. */
export async function addNetworkReserved(
  tx: Tx,
  deltas: ReadonlyMap<string, number>,
): Promise<StockChange[]> {
  const changes: StockChange[] = [];
  for (const variantId of sortedUnique(deltas.keys())) {
    const delta = deltas.get(variantId) ?? 0;
    const rows = await tx.$queryRaw<SummaryRow[]>`
      UPDATE stock_summaries
      SET network_reserved = GREATEST(0, network_reserved + ${delta}),
          version = version + 1,
          updated_at = now()
      WHERE variant_id = ${variantId}::uuid
      RETURNING variant_id, online_available, network_reserved, version`;
    changes.push(...rows.map(toChange));
  }
  return changes;
}

export async function publishStockChanges(
  tx: Tx,
  changes: readonly StockChange[],
  ids: IdGenerator,
  now: Date,
): Promise<void> {
  await writeOutbox(tx, stockUpdatedOutbox(changes, ids, now));
}

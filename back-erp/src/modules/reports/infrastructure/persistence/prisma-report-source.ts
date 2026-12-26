import { Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import { type DeadStockPage, type ReportSource } from '../../application/report-queries';
import {
  addDays,
  type DateRange,
  type LossAggregate,
  type LossKind,
  type SalesAggregate,
  type SalesGroup,
  type SalesTotalsInput,
  type TaxBucket,
  type ValuationAggregate,
  type ValuationGroup,
} from '../../domain/reports';

/** Inicio del día de Lima como instante (para filtrar `timestamptz` con su índice). */
const limaStart = (date: IsoDate) => Prisma.sql`(${date}::date::timestamp AT TIME ZONE 'America/Lima')`;
const limaDay = (column: Prisma.Sql) => Prisma.sql`(${column} AT TIME ZONE 'America/Lima')::date`;

/** Clave y etiqueta de cada agrupación de ventas (la etiqueta se toma con MIN dentro del grupo). */
const SALES_GROUPING: Record<
  SalesGroup | 'total',
  { key: Prisma.Sql; label: Prisma.Sql; order: Prisma.Sql }
> = {
  day: {
    key: Prisma.sql`to_char(${limaDay(Prisma.sql`o.placed_at`)}, 'YYYY-MM-DD')`,
    label: Prisma.sql`to_char(${limaDay(Prisma.sql`o.placed_at`)}, 'DD/MM/YYYY')`,
    order: Prisma.sql`key`,
  },
  month: {
    key: Prisma.sql`to_char(${limaDay(Prisma.sql`o.placed_at`)}, 'YYYY-MM')`,
    label: Prisma.sql`to_char(${limaDay(Prisma.sql`o.placed_at`)}, 'MM/YYYY')`,
    order: Prisma.sql`key`,
  },
  product: {
    key: Prisma.sql`l.variant_id::text`,
    label: Prisma.sql`l.sku || ' · ' || l.description`,
    order: Prisma.sql`total_cents DESC, key`,
  },
  category: {
    key: Prisma.sql`COALESCE(c.id::text, 'none')`,
    label: Prisma.sql`COALESCE(c.name, 'Sin categoría')`,
    order: Prisma.sql`total_cents DESC, key`,
  },
  total: { key: Prisma.sql`'total'`, label: Prisma.sql`'Total'`, order: Prisma.sql`key` },
};

interface SalesRecord {
  key: string;
  label: string;
  orders: number;
  units: number;
  gift_units: number;
  returned_units: number;
  list_cents: bigint;
  discount_cents: bigint;
  total_cents: bigint;
  igv_cents: bigint;
  shipped_net_cents: bigint;
  cost_cents: bigint;
  units_pending_cost: number;
}

const salesAggregate = (row: SalesRecord): SalesAggregate => ({
  key: row.key,
  label: row.label,
  orders: row.orders,
  units: row.units,
  giftUnits: row.gift_units,
  returnedUnits: row.returned_units,
  listCents: Number(row.list_cents),
  discountCents: Number(row.discount_cents),
  totalCents: Number(row.total_cents),
  igvCents: Number(row.igv_cents),
  shippedNetCents: Number(row.shipped_net_cents),
  costCents: Number(row.cost_cents),
  unitsPendingCost: row.units_pending_cost,
});

/** Pedidos de venta que cuentan: ni borradores ni anulados, colocados en el rango (fechas de Lima). */
const countedOrders = (range: DateRange) => Prisma.sql`
  o.status::text NOT IN ('draft', 'cancelled')
  AND o.placed_at >= ${limaStart(range.from)} AND o.placed_at < ${limaStart(addDays(range.to, 1))}`;

interface ValuationRecord {
  key: string;
  label: string;
  skus: number;
  units: number;
  value_cents: bigint;
}

interface DeadStockRecord {
  variant_id: string;
  sku: string;
  description: string;
  category: string | null;
  units: number;
  value_cents: bigint;
  last_sale_at: string | null;
  first_entry_at: string;
  total: number;
  value_total: bigint;
}

interface TaxRecord {
  key: string;
  documents: number;
  taxable_cents: bigint;
  igv_cents: bigint;
  other_cents: bigint;
  total_cents: bigint;
  pending: number;
}

const taxBucket = (row: TaxRecord): TaxBucket => ({
  key: row.key,
  documents: row.documents,
  taxableCents: Number(row.taxable_cents),
  igvCents: Number(row.igv_cents),
  otherCents: Number(row.other_cents),
  totalCents: Number(row.total_cents),
});

/**
 * Consultas en línea sobre las tablas de cada módulo (índices por fecha y estado, rangos acotados a
 * 366 días). Si alguna crece, pasa a una vista materializada refrescada por Vercel Cron (doc 11 §7).
 */
@Injectable()
export class PrismaReportSource implements ReportSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queryBus: QueryBus,
  ) {}

  async sales(range: DateRange, group: SalesGroup): Promise<SalesAggregate[]> {
    return (await this.salesRows(range, group)).map(salesAggregate);
  }

  async salesTotals(range: DateRange): Promise<SalesTotalsInput> {
    const [[lines], [orders]] = await Promise.all([
      this.salesRows(range, 'total'),
      this.prisma.$queryRaw<{ orders: number; shipping_cents: bigint; total_cents: bigint }[]>`
        SELECT COUNT(*)::int AS orders, COALESCE(SUM(o.shipping_cents), 0)::bigint AS shipping_cents,
               COALESCE(SUM(o.total_cents), 0)::bigint AS total_cents
          FROM sales_orders o WHERE ${countedOrders(range)}`,
    ]);
    const { key: _key, label: _label, ...totals } = salesAggregate(lines!);
    return {
      ...totals,
      orders: orders!.orders,
      shippingCents: Number(orders!.shipping_cents),
      orderTotalCents: Number(orders!.total_cents),
    };
  }

  /**
   * Por línea: unidades sin regalos, lista × unidades, descuento, total e IGV; la venta sin IGV y el
   * costo solo de lo despachado (el costo se congela al despachar), regalos incluidos en el costo.
   */
  private salesRows(range: DateRange, group: SalesGroup | 'total'): Promise<SalesRecord[]> {
    const grouping = SALES_GROUPING[group];
    return this.prisma.$queryRaw<SalesRecord[]>`
      SELECT ${grouping.key} AS key, MIN(${grouping.label}) AS label,
             COUNT(DISTINCT o.id)::int AS orders,
             COALESCE(SUM(l.quantity) FILTER (WHERE NOT l.is_gift), 0)::float8 AS units,
             COALESCE(SUM(l.quantity) FILTER (WHERE l.is_gift), 0)::float8 AS gift_units,
             COALESCE(SUM(l.quantity_returned), 0)::float8 AS returned_units,
             COALESCE(SUM(ROUND(l.unit_price_cents * l.quantity)) FILTER (WHERE NOT l.is_gift), 0)::bigint AS list_cents,
             COALESCE(SUM(l.discount_cents), 0)::bigint AS discount_cents,
             COALESCE(SUM(l.total_cents), 0)::bigint AS total_cents,
             COALESCE(SUM(l.tax_cents), 0)::bigint AS igv_cents,
             COALESCE(SUM(ROUND((l.total_cents - l.tax_cents) * l.quantity_shipped / l.quantity)), 0)::bigint
               AS shipped_net_cents,
             COALESCE(SUM(ROUND(l.quantity_shipped * COALESCE(l.unit_cost_at_sale, 0) * 100)), 0)::bigint AS cost_cents,
             COALESCE(SUM(l.quantity - l.quantity_shipped), 0)::float8 AS units_pending_cost
        FROM sales_orders o
        JOIN sales_order_lines l ON l.sales_order_id = o.id
        JOIN variants v ON v.id = l.variant_id
        JOIN products p ON p.id = v.product_id
        LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE ${countedOrders(range)}
       GROUP BY 1
       ORDER BY ${grouping.order}`;
  }

  async valuation(group: ValuationGroup, date: IsoDate | null): Promise<ValuationAggregate[]> {
    const stock =
      group === 'warehouse'
        ? Prisma.sql`SELECT ws.variant_id, ws.warehouse_id, ws.on_hand AS units,
                            ROUND(ws.on_hand * sv.average_unit_cost * 100) AS value_cents
                       FROM warehouse_stocks ws JOIN stock_valuations sv ON sv.variant_id = ws.variant_id
                      WHERE ws.on_hand > 0`
        : date === null
          ? Prisma.sql`SELECT variant_id, NULL::uuid AS warehouse_id, quantity AS units, total_value_cents AS value_cents
                         FROM stock_valuations WHERE quantity > 0`
          : Prisma.sql`SELECT variant_id, NULL::uuid AS warehouse_id, units, ROUND(units * cost * 100) AS value_cents
                         FROM (SELECT DISTINCT ON (m.variant_id) m.variant_id, m.balance_quantity_after AS units,
                                      m.average_cost_after AS cost
                                 FROM stock_movements m
                                WHERE m.occurred_at < ${limaStart(addDays(date, 1))}
                                  AND m.balance_quantity_after IS NOT NULL
                                ORDER BY m.variant_id, m.occurred_at DESC, m.id DESC) latest
                        WHERE units > 0`;
    const key = group === 'warehouse' ? Prisma.sql`w.id::text` : Prisma.sql`COALESCE(c.id::text, 'none')`;
    const label =
      group === 'warehouse'
        ? Prisma.sql`w.code || ' · ' || w.name`
        : Prisma.sql`COALESCE(c.name, 'Sin categoría')`;
    const rows = await this.prisma.$queryRaw<ValuationRecord[]>`
      WITH stock AS (${stock})
      SELECT ${key} AS key, MIN(${label}) AS label, COUNT(DISTINCT s.variant_id)::int AS skus,
             SUM(s.units)::float8 AS units, SUM(s.value_cents)::bigint AS value_cents
        FROM stock s
        JOIN variants v ON v.id = s.variant_id
        JOIN products p ON p.id = v.product_id
        LEFT JOIN product_categories c ON c.id = p.category_id
        LEFT JOIN warehouses w ON w.id = s.warehouse_id
       GROUP BY 1`;
    return rows.map((row) => ({
      key: row.key,
      label: row.label,
      skus: row.skus,
      units: row.units,
      valueCents: Number(row.value_cents),
    }));
  }

  /** Con stock y sin ventas desde el corte, que entraron antes del corte (lo recién comprado no cuenta). */
  async deadStock(cutoff: IsoDate, page: number, pageSize: number): Promise<DeadStockPage> {
    const since = limaStart(cutoff);
    const rows = await this.prisma.$queryRaw<DeadStockRecord[]>`
      WITH facts AS (
        SELECT sv.variant_id, sv.quantity, sv.total_value_cents,
               (SELECT MAX(m.occurred_at) FROM stock_movements m
                  JOIN inventory_documents d ON d.id = m.document_id
                 WHERE m.variant_id = sv.variant_id AND d.type = 'sale_shipment') AS last_sale,
               (SELECT MIN(m.occurred_at) FROM stock_movements m
                 WHERE m.variant_id = sv.variant_id AND m.direction = 'in') AS first_in
          FROM stock_valuations sv
         WHERE sv.quantity > 0
      )
      SELECT f.variant_id, v.sku, v.name AS description, c.name AS category,
             f.quantity::float8 AS units, f.total_value_cents AS value_cents,
             to_char(${limaDay(Prisma.sql`f.last_sale`)}, 'YYYY-MM-DD') AS last_sale_at,
             to_char(${limaDay(Prisma.sql`f.first_in`)}, 'YYYY-MM-DD') AS first_entry_at,
             COUNT(*) OVER ()::int AS total, SUM(f.total_value_cents) OVER ()::bigint AS value_total
        FROM facts f
        JOIN variants v ON v.id = f.variant_id
        JOIN products p ON p.id = v.product_id
        LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE (f.last_sale IS NULL OR f.last_sale < ${since}) AND f.first_in < ${since}
       ORDER BY f.total_value_cents DESC, v.sku
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    const first = rows[0];
    return {
      total: first?.total ?? 0,
      valueCents: Number(first?.value_total ?? 0n),
      items: rows.map((row) => ({
        variantId: row.variant_id,
        sku: row.sku,
        description: row.description,
        category: row.category,
        units: row.units,
        valueCents: Number(row.value_cents),
        lastSaleAt: row.last_sale_at,
        firstEntryAt: row.first_entry_at,
      })),
    };
  }

  /** En soles (tipo de cambio del comprobante); las notas de crédito restan. Gratuitos fuera de la base. */
  async salesTax(range: DateRange): Promise<{ buckets: TaxBucket[]; pendingSunat: number }> {
    const rows = await this.prisma.$queryRaw<TaxRecord[]>`
      SELECT i.doc_type::text AS key, COUNT(*)::int AS documents,
             SUM(s.sign * ROUND(i.taxable_base_cents * s.rate))::bigint AS taxable_cents,
             SUM(s.sign * ROUND(i.igv_cents * s.rate))::bigint AS igv_cents,
             SUM(s.sign * ROUND((i.exempt_cents + i.unaffected_cents) * s.rate))::bigint AS other_cents,
             SUM(s.sign * ROUND(i.total_cents * s.rate))::bigint AS total_cents,
             COUNT(*) FILTER (WHERE i.status IN ('queued', 'sent'))::int AS pending
        FROM invoices i
        CROSS JOIN LATERAL (SELECT CASE WHEN i.doc_type = 'nota_credito' THEN -1 ELSE 1 END AS sign,
                                   COALESCE(i.exchange_rate, 1) AS rate) s
       WHERE i.issue_date BETWEEN ${range.from}::date AND ${range.to}::date
         AND i.status NOT IN ('draft', 'rejected')
       GROUP BY i.doc_type
       ORDER BY i.doc_type`;
    return {
      buckets: rows.map(taxBucket),
      pendingSunat: rows.reduce((total, row) => total + row.pending, 0),
    };
  }

  async purchaseTax(period: string): Promise<{ buckets: TaxBucket[]; perceptionsCents: number }> {
    const rows = await this.prisma.$queryRaw<TaxRecord[]>`
      SELECT si.currency AS key, COUNT(*)::int AS documents,
             SUM(s.sign * ROUND(si.taxable_base_cents * s.rate))::bigint AS taxable_cents,
             SUM(s.sign * ROUND(si.igv_cents * s.rate))::bigint AS igv_cents,
             SUM(s.sign * ROUND((si.non_taxable_cents + si.isc_cents + si.icbper_cents + si.other_taxes_cents) * s.rate))::bigint
               AS other_cents,
             SUM(s.sign * ROUND(si.total_cents * s.rate))::bigint AS total_cents,
             0 AS pending
        FROM supplier_invoices si
        CROSS JOIN LATERAL (SELECT CASE WHEN si.doc_type = 'nota_credito' THEN -1 ELSE 1 END AS sign,
                                   COALESCE(si.exchange_rate, 1) AS rate) s
       WHERE si.tax_period = ${period} AND si.status NOT IN ('draft', 'cancelled')
       GROUP BY si.currency
       ORDER BY si.currency`;
    // DAM pagadas en el mes: base = CIF en soles + ad valorem + ISC; IGV + IPM son crédito fiscal.
    const [dam] = await this.prisma.$queryRaw<(TaxRecord & { perception_cents: bigint })[]>`
      SELECT 'DAM' AS key, COUNT(*)::int AS documents,
             COALESCE(SUM(ROUND((d.fob_usd_cents + d.freight_usd_cents + d.insurance_usd_cents) * d.exchange_rate)
                          + d.ad_valorem_cents + d.isc_cents), 0)::bigint AS taxable_cents,
             COALESCE(SUM(d.igv_cents + d.ipm_cents), 0)::bigint AS igv_cents,
             COALESCE(SUM(d.fees_cents + d.other_cents), 0)::bigint AS other_cents,
             COALESCE(SUM(d.total_cents - d.perception_cents), 0)::bigint AS total_cents,
             0 AS pending,
             COALESCE(SUM(d.perception_cents), 0)::bigint AS perception_cents
        FROM customs_declarations d
       WHERE d.status = 'paid' AND to_char(d.paid_on, 'YYYY-MM') = ${period}`;
    const buckets = rows.map(taxBucket);
    if (dam !== undefined && dam.documents > 0) buckets.push(taxBucket(dam));
    return { buckets, perceptionsCents: Number(dam?.perception_cents ?? 0n) };
  }

  async losses(year: number): Promise<LossAggregate[]> {
    const rows = await this.prisma.$queryRaw<
      { kind: LossKind; documents: number; units: number; value: bigint }[]
    >`
      SELECT d.type::text AS kind, COUNT(DISTINCT d.id)::int AS documents,
             SUM(m.quantity)::float8 AS units, SUM(m.total_cost_cents)::bigint AS value
        FROM inventory_documents d
        JOIN stock_movements m ON m.document_id = d.id
       WHERE d.type IN ('shrinkage', 'damage', 'theft', 'internal_consumption')
         AND d.status = 'posted' AND m.direction = 'out'
         AND m.occurred_at >= ${limaStart(`${year}-01-01`)} AND m.occurred_at < ${limaStart(`${year + 1}-01-01`)}
       GROUP BY d.type`;
    return rows.map((row) => ({
      kind: row.kind,
      documents: row.documents,
      units: row.units,
      valueCents: Number(row.value),
    }));
  }

  async uitCents(year: number): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', 'uit', `${year}-01-01`),
    );
    return setting.ok ? Math.round(Number(setting.value.decimalValue) * 100) : null;
  }
}

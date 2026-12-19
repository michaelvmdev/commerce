import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

/** Rango más largo que acepta un reporte en línea (doc 11 §7: nada de consultas sin límite). */
export const MAX_RANGE_DAYS = 366;
export const DEAD_STOCK_DAYS = { min: 30, max: 730, default: 90 } as const;
/** Desmedros acumulados en el año hasta los que basta un informe en lugar del acta notarial (doc 13 §13). */
export const DESMEDRO_REPORT_LIMIT_UIT = 10;

export const SALES_GROUPS = ['day', 'month', 'product', 'category'] as const;
export type SalesGroup = (typeof SALES_GROUPS)[number];
export const VALUATION_GROUPS = ['category', 'warehouse'] as const;
export type ValuationGroup = (typeof VALUATION_GROUPS)[number];

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY_MS = 86_400_000;

export interface DateRange {
  readonly from: IsoDate;
  readonly to: IsoDate;
}

const isRealDate = (value: string) =>
  ISO_DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Fechas de Lima, ambas inclusivas; sin `to`, hoy; sin `from`, el primer día del mes de `to`. */
export function parseDateRange(
  from: string | null,
  to: string | null,
  today: IsoDate,
): Result<DateRange, DomainError> {
  const end = to ?? today;
  const start = from ?? `${end.slice(0, 7)}-01`;
  if (!isRealDate(start) || !isRealDate(end) || start > end) {
    return err(
      DomainError.validation('reports.invalid_range', 'El rango de fechas no es válido', { from, to }),
    );
  }
  if (daysBetween(start, end) >= MAX_RANGE_DAYS) {
    return err(
      DomainError.validation('reports.range_too_long', `El rango no puede pasar de ${MAX_RANGE_DAYS} días`, {
        from: start,
        to: end,
      }),
    );
  }
  return ok({ from: start, to: end });
}

export interface Period extends DateRange {
  readonly period: string;
}

/** Periodo tributario `YYYY-MM` (sin periodo, el mes en curso); no se aceptan periodos futuros. */
export function parsePeriod(value: string | null, today: IsoDate): Result<Period, DomainError> {
  const period = value ?? today.slice(0, 7);
  const match = PERIOD.exec(period);
  if (match === null || period > today.slice(0, 7)) {
    return err(
      DomainError.validation('reports.invalid_period', 'El periodo debe ser YYYY-MM y no futuro', { period }),
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return ok({ period, from: `${period}-01`, to: `${period}-${String(last).padStart(2, '0')}` });
}

/** Año calendario (sin año, el en curso); no futuro ni anterior a 2000. */
export function parseYear(value: number | null, today: IsoDate): Result<number, DomainError> {
  const year = value ?? Number(today.slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > Number(today.slice(0, 4))) {
    return err(DomainError.validation('reports.invalid_year', 'El año no es válido', { year: value }));
  }
  return ok(year);
}

/** Fecha de corte del inventario sin movimiento: sin ventas desde entonces. */
export function deadStockCutoff(days: number | null, today: IsoDate): Result<IsoDate, DomainError> {
  const value = days ?? DEAD_STOCK_DAYS.default;
  if (!Number.isInteger(value) || value < DEAD_STOCK_DAYS.min || value > DEAD_STOCK_DAYS.max) {
    return err(
      DomainError.validation(
        'reports.invalid_days',
        `Los días deben estar entre ${DEAD_STOCK_DAYS.min} y ${DEAD_STOCK_DAYS.max}`,
        { days },
      ),
    );
  }
  return ok(addDays(today, -value));
}

/** Porcentaje con dos decimales; null si no hay base. */
export function percent(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round((part / whole) * 10_000) / 100;
}

// ─── Ventas ──────────────────────────────────────────────────────────────────

/** Sumas por grupo tal como salen de la BD (céntimos y unidades). */
export interface SalesAggregate {
  readonly key: string;
  readonly label: string;
  readonly orders: number;
  readonly units: number;
  readonly giftUnits: number;
  readonly returnedUnits: number;
  /** Precio de lista con IGV × unidades. */
  readonly listCents: number;
  readonly discountCents: number;
  /** Lo cobrado por los productos, con IGV. */
  readonly totalCents: number;
  readonly igvCents: number;
  /** Venta sin IGV de lo ya despachado (lo que tiene costo). */
  readonly shippedNetCents: number;
  /** Costo de lo despachado, regalos incluidos (doc 11 §2). */
  readonly costCents: number;
  /** Unidades vendidas aún sin despachar (sin costo todavía). */
  readonly unitsPendingCost: number;
}

export interface SalesRow extends SalesAggregate {
  /** Venta sin IGV: total − IGV. */
  readonly netCents: number;
  readonly marginCents: number;
  readonly marginPercent: number | null;
  readonly discountPercent: number | null;
}

export function salesRow(aggregate: SalesAggregate): SalesRow {
  const marginCents = aggregate.shippedNetCents - aggregate.costCents;
  return {
    ...aggregate,
    netCents: aggregate.totalCents - aggregate.igvCents,
    marginCents,
    marginPercent: percent(marginCents, aggregate.shippedNetCents),
    discountPercent: percent(aggregate.discountCents, aggregate.listCents),
  };
}

export interface SalesTotalsInput extends Omit<SalesAggregate, 'key' | 'label'> {
  readonly shippingCents: number;
  /** Lo cobrado por pedido (productos + envío, con IGV). */
  readonly orderTotalCents: number;
}

export interface SalesTotals extends Omit<SalesRow, 'key' | 'label'> {
  readonly shippingCents: number;
  readonly orderTotalCents: number;
  /** Ticket promedio con IGV y envío (AOV). */
  readonly averageOrderCents: number | null;
  readonly unitsPerOrder: number | null;
}

export function salesTotals(input: SalesTotalsInput): SalesTotals {
  const { key: _key, label: _label, ...row } = salesRow({ ...input, key: '', label: '' });
  return {
    ...row,
    shippingCents: input.shippingCents,
    orderTotalCents: input.orderTotalCents,
    averageOrderCents: input.orders === 0 ? null : Math.round(input.orderTotalCents / input.orders),
    unitsPerOrder: input.orders === 0 ? null : Math.round((input.units / input.orders) * 100) / 100,
  };
}

// ─── Valorización ────────────────────────────────────────────────────────────

export interface ValuationAggregate {
  readonly key: string;
  readonly label: string;
  readonly skus: number;
  readonly units: number;
  readonly valueCents: number;
}

export interface ValuationRow extends ValuationAggregate {
  readonly sharePercent: number | null;
}

export function valuationRows(groups: readonly ValuationAggregate[]): {
  rows: ValuationRow[];
  total: ValuationAggregate;
} {
  const total = groups.reduce(
    (sum, group) => ({
      ...sum,
      skus: sum.skus + group.skus,
      units: sum.units + group.units,
      valueCents: sum.valueCents + group.valueCents,
    }),
    { key: 'total', label: 'Total', skus: 0, units: 0, valueCents: 0 },
  );
  const rows = [...groups]
    .sort((a, b) => b.valueCents - a.valueCents || a.label.localeCompare(b.label))
    .map((group) => ({ ...group, sharePercent: percent(group.valueCents, total.valueCents) }));
  return { rows, total };
}

// ─── IGV del periodo ─────────────────────────────────────────────────────────

/** Ventas por tipo de comprobante (las notas de crédito restan) o compras por moneda, en soles. */
export interface TaxBucket {
  readonly key: string;
  readonly documents: number;
  readonly taxableCents: number;
  readonly igvCents: number;
  readonly otherCents: number;
  readonly totalCents: number;
}

export interface IgvSettlement {
  readonly salesTaxableCents: number;
  readonly debitCents: number;
  readonly purchasesTaxableCents: number;
  readonly creditCents: number;
  /** Débito − crédito si es positivo. */
  readonly igvPayableCents: number;
  /** Crédito − débito si es positivo (saldo a favor que pasa al mes siguiente). */
  readonly creditBalanceCents: number;
}

const sum = (buckets: readonly TaxBucket[], field: 'taxableCents' | 'igvCents') =>
  buckets.reduce((total, bucket) => total + bucket[field], 0);

/**
 * Liquidación simplificada del IGV del mes (doc 16 §9.1, paso 8): débito fiscal de lo emitido − crédito
 * fiscal de lo registrado. Sin percepciones, retenciones ni el saldo a favor del mes anterior.
 */
export function igvSettlement(sales: readonly TaxBucket[], purchases: readonly TaxBucket[]): IgvSettlement {
  const debitCents = sum(sales, 'igvCents');
  const creditCents = sum(purchases, 'igvCents');
  return {
    salesTaxableCents: sum(sales, 'taxableCents'),
    debitCents,
    purchasesTaxableCents: sum(purchases, 'taxableCents'),
    creditCents,
    igvPayableCents: Math.max(debitCents - creditCents, 0),
    creditBalanceCents: Math.max(creditCents - debitCents, 0),
  };
}

// ─── Mermas y desmedros ──────────────────────────────────────────────────────

export const LOSS_KINDS = {
  shrinkage: 'Merma',
  damage: 'Desmedro',
  theft: 'Robo o hurto',
  internal_consumption: 'Consumo interno',
} as const;
export type LossKind = keyof typeof LOSS_KINDS;

export interface LossAggregate {
  readonly kind: LossKind;
  readonly documents: number;
  readonly units: number;
  readonly valueCents: number;
}

export interface LossSummary {
  readonly rows: (LossAggregate & { readonly label: string })[];
  readonly totalValueCents: number;
  /** 10 UIT del año en céntimos; null si no hay UIT configurada. */
  readonly desmedroLimitCents: number | null;
  readonly desmedroValueCents: number;
  /** Desmedros por encima del límite: destrucción ante notario con aviso previo a SUNAT. */
  readonly notaryRequired: boolean | null;
}

export function lossSummary(aggregates: readonly LossAggregate[], uitCents: number | null): LossSummary {
  const byKind = new Map(aggregates.map((aggregate) => [aggregate.kind, aggregate]));
  const rows = (Object.keys(LOSS_KINDS) as LossKind[]).map((kind) => ({
    kind,
    label: LOSS_KINDS[kind],
    documents: byKind.get(kind)?.documents ?? 0,
    units: byKind.get(kind)?.units ?? 0,
    valueCents: byKind.get(kind)?.valueCents ?? 0,
  }));
  const desmedroValueCents = byKind.get('damage')?.valueCents ?? 0;
  const desmedroLimitCents = uitCents === null ? null : uitCents * DESMEDRO_REPORT_LIMIT_UIT;
  return {
    rows,
    totalValueCents: rows.reduce((total, row) => total + row.valueCents, 0),
    desmedroLimitCents,
    desmedroValueCents,
    notaryRequired: desmedroLimitCents === null ? null : desmedroValueCents > desmedroLimitCents,
  };
}

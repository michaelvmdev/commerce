import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { CLOCK } from '../../../shared/application/tokens';
import {
  type DateRange,
  DEAD_STOCK_DAYS,
  deadStockCutoff,
  igvSettlement,
  type IgvSettlement,
  type LossAggregate,
  lossSummary,
  type LossSummary,
  parseDateRange,
  parsePeriod,
  parseYear,
  type SalesAggregate,
  type SalesGroup,
  salesRow,
  type SalesRow,
  salesTotals,
  type SalesTotals,
  type SalesTotalsInput,
  type TaxBucket,
  type ValuationAggregate,
  type ValuationGroup,
  valuationRows,
  type ValuationRow,
} from '../domain/reports';

export const REPORT_SOURCE = Symbol('REPORT_SOURCE');

export interface DeadStockItem {
  readonly variantId: string;
  readonly sku: string;
  readonly description: string;
  readonly category: string | null;
  readonly units: number;
  readonly valueCents: number;
  /** Última salida por venta; null si nunca se vendió. */
  readonly lastSaleAt: IsoDate | null;
  /** Primera entrada al inventario. */
  readonly firstEntryAt: IsoDate;
}

export interface DeadStockPage {
  readonly items: DeadStockItem[];
  readonly total: number;
  readonly valueCents: number;
}

/** Lectura de los datos de otros módulos para los reportes (solo consultas). */
export interface ReportSource {
  sales(range: DateRange, group: SalesGroup): Promise<SalesAggregate[]>;
  salesTotals(range: DateRange): Promise<SalesTotalsInput>;
  /** Sin fecha, la valorización actual; con fecha, la del cierre de ese día de Lima (solo por categoría). */
  valuation(group: ValuationGroup, date: IsoDate | null): Promise<ValuationAggregate[]>;
  deadStock(cutoff: IsoDate, page: number, pageSize: number): Promise<DeadStockPage>;
  /** Comprobantes emitidos en el rango (sin borradores ni rechazados), en soles; notas en negativo. */
  salesTax(range: DateRange): Promise<{ buckets: TaxBucket[]; pendingSunat: number }>;
  /**
   * Facturas de proveedor del periodo tributario (sin borradores ni anuladas), en soles, por moneda, y
   * las DAM pagadas en el mes (`DAM`: IGV + IPM como crédito) con sus percepciones aparte.
   */
  purchaseTax(period: string): Promise<{ buckets: TaxBucket[]; perceptionsCents: number }>;
  losses(year: number): Promise<LossAggregate[]>;
  /** UIT vigente el 1 de enero del año, en céntimos. */
  uitCents(year: number): Promise<number | null>;
}

const today = (clock: Clock) => limaDate(clock.now());

// ─── Ventas ──────────────────────────────────────────────────────────────────

export interface SalesReport extends DateRange {
  readonly groupBy: SalesGroup;
  readonly rows: SalesRow[];
  readonly totals: SalesTotals;
}

export class SalesReportQuery {
  constructor(readonly input: { from: string | null; to: string | null; groupBy: SalesGroup }) {}
}

@QueryHandler(SalesReportQuery)
export class SalesReportHandler implements IQueryHandler<SalesReportQuery, Result<SalesReport, DomainError>> {
  constructor(
    @Inject(REPORT_SOURCE) private readonly source: ReportSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ input }: SalesReportQuery): Promise<Result<SalesReport, DomainError>> {
    const range = parseDateRange(input.from, input.to, today(this.clock));
    if (!range.ok) return range;
    const [groups, totals] = await Promise.all([
      this.source.sales(range.value, input.groupBy),
      this.source.salesTotals(range.value),
    ]);
    return ok({
      ...range.value,
      groupBy: input.groupBy,
      rows: groups.map(salesRow),
      totals: salesTotals(totals),
    });
  }
}

// ─── Inventario ──────────────────────────────────────────────────────────────

export interface ValuationReport {
  /** null = al momento de la consulta. */
  readonly date: IsoDate | null;
  readonly groupBy: ValuationGroup;
  readonly rows: ValuationRow[];
  readonly total: ValuationAggregate;
}

export class InventoryValuationQuery {
  constructor(readonly input: { date: string | null; groupBy: ValuationGroup }) {}
}

@QueryHandler(InventoryValuationQuery)
export class InventoryValuationHandler implements IQueryHandler<
  InventoryValuationQuery,
  Result<ValuationReport, DomainError>
> {
  constructor(
    @Inject(REPORT_SOURCE) private readonly source: ReportSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ input }: InventoryValuationQuery): Promise<Result<ValuationReport, DomainError>> {
    let date: IsoDate | null = null;
    if (input.date !== null) {
      const parsed = parseDateRange(input.date, input.date, today(this.clock));
      if (!parsed.ok || input.date > today(this.clock)) {
        return err(DomainError.validation('reports.invalid_date', 'La fecha no es válida o es futura'));
      }
      if (input.groupBy === 'warehouse') {
        return err(
          DomainError.validation(
            'reports.warehouse_needs_current',
            'La valorización por almacén solo se da a la fecha actual (el costo promedio es de la empresa)',
          ),
        );
      }
      date = parsed.value.from;
    }
    const groups = await this.source.valuation(input.groupBy, date);
    return ok({ date, groupBy: input.groupBy, ...valuationRows(groups) });
  }
}

export interface DeadStockReport extends DeadStockPage {
  readonly days: number;
  readonly cutoff: IsoDate;
  readonly page: number;
  readonly pageSize: number;
}

export class DeadStockQuery {
  constructor(readonly input: { days: number | null; page: number; pageSize: number }) {}
}

@QueryHandler(DeadStockQuery)
export class DeadStockHandler implements IQueryHandler<DeadStockQuery, Result<DeadStockReport, DomainError>> {
  constructor(
    @Inject(REPORT_SOURCE) private readonly source: ReportSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ input }: DeadStockQuery): Promise<Result<DeadStockReport, DomainError>> {
    const cutoff = deadStockCutoff(input.days, today(this.clock));
    if (!cutoff.ok) return cutoff;
    const page = await this.source.deadStock(cutoff.value, input.page, input.pageSize);
    return ok({
      ...page,
      days: input.days ?? DEAD_STOCK_DAYS.default,
      cutoff: cutoff.value,
      page: input.page,
      pageSize: input.pageSize,
    });
  }
}

// ─── IGV ─────────────────────────────────────────────────────────────────────

export interface IgvReport extends DateRange {
  readonly period: string;
  readonly sales: TaxBucket[];
  readonly purchases: TaxBucket[];
  readonly settlement: IgvSettlement;
  /** Percepciones del IGV pagadas en las DAM del mes (pago a cuenta, no crédito fiscal). */
  readonly importPerceptionsCents: number;
  /** Comprobantes del periodo que SUNAT aún no aceptó: la cifra puede cambiar. */
  readonly pendingSunat: number;
}

export class IgvReportQuery {
  constructor(readonly period: string | null) {}
}

@QueryHandler(IgvReportQuery)
export class IgvReportHandler implements IQueryHandler<IgvReportQuery, Result<IgvReport, DomainError>> {
  constructor(
    @Inject(REPORT_SOURCE) private readonly source: ReportSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: IgvReportQuery): Promise<Result<IgvReport, DomainError>> {
    const period = parsePeriod(query.period, today(this.clock));
    if (!period.ok) return period;
    const [sales, purchases] = await Promise.all([
      this.source.salesTax(period.value),
      this.source.purchaseTax(period.value.period),
    ]);
    return ok({
      ...period.value,
      sales: sales.buckets,
      purchases: purchases.buckets,
      settlement: igvSettlement(sales.buckets, purchases.buckets),
      importPerceptionsCents: purchases.perceptionsCents,
      pendingSunat: sales.pendingSunat,
    });
  }
}

// ─── Mermas y desmedros ──────────────────────────────────────────────────────

export interface LossReport extends LossSummary {
  readonly year: number;
}

export class LossReportQuery {
  constructor(readonly year: number | null) {}
}

@QueryHandler(LossReportQuery)
export class LossReportHandler implements IQueryHandler<LossReportQuery, Result<LossReport, DomainError>> {
  constructor(
    @Inject(REPORT_SOURCE) private readonly source: ReportSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: LossReportQuery): Promise<Result<LossReport, DomainError>> {
    const year = parseYear(query.year, today(this.clock));
    if (!year.ok) return year;
    const [losses, uit] = await Promise.all([
      this.source.losses(year.value),
      this.source.uitCents(year.value),
    ]);
    return ok({ year: year.value, ...lossSummary(losses, uit) });
  }
}

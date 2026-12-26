import { type DomainError, FixedClock, type Result } from '@commerce/kernel';

import {
  DeadStockHandler,
  DeadStockQuery,
  type DeadStockPage,
  IgvReportHandler,
  IgvReportQuery,
  InventoryValuationHandler,
  InventoryValuationQuery,
  LossReportHandler,
  LossReportQuery,
  type ReportSource,
  SalesReportHandler,
  SalesReportQuery,
} from './application/report-queries';
import {
  addDays,
  daysBetween,
  deadStockCutoff,
  igvSettlement,
  lossSummary,
  parseDateRange,
  parsePeriod,
  parseYear,
  percent,
  type SalesAggregate,
  salesRow,
  salesTotals,
  type TaxBucket,
  valuationRows,
} from './domain/reports';

const TODAY = '2026-12-19';

function code<T>(result: Result<T, DomainError>): string | null {
  return result.ok ? null : result.error.code;
}

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const aggregate = (overrides: Partial<SalesAggregate> = {}): SalesAggregate => ({
  key: '2026-12-01',
  label: '01/12/2026',
  orders: 2,
  units: 3,
  giftUnits: 1,
  returnedUnits: 0,
  listCents: 20_000,
  discountCents: 2_000,
  totalCents: 18_000,
  igvCents: 2_746,
  shippedNetCents: 10_000,
  costCents: 6_000,
  unitsPendingCost: 1,
  ...overrides,
});

const bucket = (key: string, taxableCents: number, igvCents: number): TaxBucket => ({
  key,
  documents: 1,
  taxableCents,
  igvCents,
  otherCents: 0,
  totalCents: taxableCents + igvCents,
});

describe('reports domain', () => {
  it('calcula días y fechas', () => {
    expect(daysBetween('2026-01-01', '2026-12-31')).toBe(364);
    expect(addDays('2026-12-19', -90)).toBe('2026-09-20');
    expect(percent(1, 3)).toBe(33.33);
    expect(percent(1, 0)).toBeNull();
  });

  it('valida el rango de fechas', () => {
    expect(value(parseDateRange(null, null, TODAY))).toEqual({ from: '2026-12-01', to: TODAY });
    expect(value(parseDateRange('2026-01-01', '2026-06-30', TODAY))).toEqual({
      from: '2026-01-01',
      to: '2026-06-30',
    });
    expect(code(parseDateRange('2026-02-30', null, TODAY))).toBe('reports.invalid_range');
    expect(code(parseDateRange('2026-12-20', '2026-12-01', TODAY))).toBe('reports.invalid_range');
    expect(code(parseDateRange('12/01/2026', null, TODAY))).toBe('reports.invalid_range');
    expect(code(parseDateRange('2025-01-01', '2026-01-02', TODAY))).toBe('reports.range_too_long');
    expect(value(parseDateRange('2025-01-01', '2026-01-01', TODAY)).from).toBe('2025-01-01');
  });

  it('valida el periodo, el año y los días del inventario sin movimiento', () => {
    expect(value(parsePeriod(null, TODAY))).toEqual({
      period: '2026-12',
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(value(parsePeriod('2024-02', TODAY))).toMatchObject({ to: '2024-02-29' });
    expect(code(parsePeriod('2027-01', TODAY))).toBe('reports.invalid_period');
    expect(code(parsePeriod('2026-13', TODAY))).toBe('reports.invalid_period');
    expect(value(parseYear(null, TODAY))).toBe(2026);
    expect(code(parseYear(2027, TODAY))).toBe('reports.invalid_year');
    expect(code(parseYear(1999, TODAY))).toBe('reports.invalid_year');
    expect(value(deadStockCutoff(null, TODAY))).toBe('2026-09-20');
    expect(value(deadStockCutoff(180, TODAY))).toBe('2026-06-22');
    expect(code(deadStockCutoff(10, TODAY))).toBe('reports.invalid_days');
    expect(code(deadStockCutoff(45.5, TODAY))).toBe('reports.invalid_days');
  });

  it('arma el margen con lo despachado y los totales de ventas', () => {
    expect(salesRow(aggregate())).toMatchObject({
      netCents: 15_254,
      marginCents: 4_000,
      marginPercent: 40,
      discountPercent: 10,
    });
    expect(
      salesRow(aggregate({ shippedNetCents: 0, costCents: 0, listCents: 0, discountCents: 0 })),
    ).toMatchObject({
      marginPercent: null,
      discountPercent: null,
    });
    const { key: _key, label: _label, ...base } = aggregate();
    expect(salesTotals({ ...base, shippingCents: 1_000, orderTotalCents: 19_001 })).toMatchObject({
      shippingCents: 1_000,
      averageOrderCents: 9_501,
      unitsPerOrder: 1.5,
      marginCents: 4_000,
    });
    expect(salesTotals({ ...base, orders: 0, shippingCents: 0, orderTotalCents: 0 })).toMatchObject({
      averageOrderCents: null,
      unitsPerOrder: null,
    });
  });

  it('ordena la valorización por valor y calcula la participación', () => {
    const { rows, total } = valuationRows([
      { key: 'b', label: 'Bolsos', skus: 1, units: 2, valueCents: 1_000 },
      { key: 'p', label: 'Polos', skus: 2, units: 10, valueCents: 3_000 },
      { key: 'a', label: 'Accesorios', skus: 1, units: 1, valueCents: 1_000 },
    ]);
    expect(rows.map((row) => [row.label, row.sharePercent])).toEqual([
      ['Polos', 60],
      ['Accesorios', 20],
      ['Bolsos', 20],
    ]);
    expect(total).toEqual({ key: 'total', label: 'Total', skus: 4, units: 13, valueCents: 5_000 });
    expect(valuationRows([]).total.valueCents).toBe(0);
  });

  it('liquida el IGV: a pagar o saldo a favor', () => {
    const sales = [bucket('boleta', 10_000, 1_800), bucket('nota_credito', -1_000, -180)];
    expect(igvSettlement(sales, [bucket('PEN', 5_000, 900)])).toEqual({
      salesTaxableCents: 9_000,
      debitCents: 1_620,
      purchasesTaxableCents: 5_000,
      creditCents: 900,
      igvPayableCents: 720,
      creditBalanceCents: 0,
    });
    expect(igvSettlement([], [bucket('USD', 5_000, 900)])).toMatchObject({
      igvPayableCents: 0,
      creditBalanceCents: 900,
    });
  });

  it('resume mermas y desmedros contra el límite de 10 UIT', () => {
    const summary = lossSummary(
      [
        { kind: 'damage', documents: 2, units: 5, valueCents: 6_000_000 },
        { kind: 'theft', documents: 1, units: 1, valueCents: 500 },
      ],
      550_000,
    );
    expect(summary.rows.map((row) => [row.label, row.valueCents])).toEqual([
      ['Merma', 0],
      ['Desmedro', 6_000_000],
      ['Robo o hurto', 500],
      ['Consumo interno', 0],
    ]);
    expect(summary).toMatchObject({
      totalValueCents: 6_000_500,
      desmedroLimitCents: 5_500_000,
      desmedroValueCents: 6_000_000,
      notaryRequired: true,
    });
    expect(lossSummary([], null)).toMatchObject({ desmedroLimitCents: null, notaryRequired: null });
    expect(lossSummary([], 550_000).notaryRequired).toBe(false);
  });
});

class FakeSource implements ReportSource {
  calls: unknown[][] = [];

  sales(...args: unknown[]) {
    this.calls.push(['sales', ...args]);
    return Promise.resolve([aggregate()]);
  }

  salesTotals() {
    const { key: _key, label: _label, ...base } = aggregate();
    return Promise.resolve({ ...base, shippingCents: 0, orderTotalCents: 18_000 });
  }

  valuation(...args: unknown[]) {
    this.calls.push(['valuation', ...args]);
    return Promise.resolve([{ key: 'p', label: 'Polos', skus: 1, units: 2, valueCents: 1_000 }]);
  }

  deadStock(...args: unknown[]): Promise<DeadStockPage> {
    this.calls.push(['deadStock', ...args]);
    return Promise.resolve({ items: [], total: 0, valueCents: 0 });
  }

  salesTax(...args: unknown[]) {
    this.calls.push(['salesTax', ...args]);
    return Promise.resolve({ buckets: [bucket('boleta', 10_000, 1_800)], pendingSunat: 2 });
  }

  purchaseTax(...args: unknown[]) {
    this.calls.push(['purchaseTax', ...args]);
    return Promise.resolve({ buckets: [bucket('PEN', 5_000, 900)], perceptionsCents: 0 });
  }

  losses(...args: unknown[]) {
    this.calls.push(['losses', ...args]);
    return Promise.resolve([]);
  }

  uitCents(...args: unknown[]) {
    this.calls.push(['uitCents', ...args]);
    return Promise.resolve(550_000);
  }
}

describe('reports queries', () => {
  const clock = new FixedClock(new Date('2026-12-19T15:00:00Z'));
  let source: FakeSource;

  beforeEach(() => {
    source = new FakeSource();
  });

  it('reporte de ventas: valida el rango y agrupa', async () => {
    const handler = new SalesReportHandler(source, clock);
    const report = value(
      await handler.execute(new SalesReportQuery({ from: null, to: null, groupBy: 'month' })),
    );
    expect(report).toMatchObject({ from: '2026-12-01', to: TODAY, groupBy: 'month', totals: { orders: 2 } });
    expect(report.rows[0]).toMatchObject({ marginCents: 4_000 });
    expect(source.calls).toEqual([['sales', { from: '2026-12-01', to: TODAY }, 'month']]);
    expect(
      code(
        await handler.execute(new SalesReportQuery({ from: '2026-12-20', to: '2026-12-01', groupBy: 'day' })),
      ),
    ).toBe('reports.invalid_range');
  });

  it('valorización: actual, a una fecha y por almacén solo actual', async () => {
    const handler = new InventoryValuationHandler(source, clock);
    expect(
      value(await handler.execute(new InventoryValuationQuery({ date: null, groupBy: 'warehouse' }))),
    ).toMatchObject({
      date: null,
      total: { valueCents: 1_000 },
    });
    expect(
      value(await handler.execute(new InventoryValuationQuery({ date: '2026-11-30', groupBy: 'category' })))
        .date,
    ).toBe('2026-11-30');
    expect(source.calls).toEqual([
      ['valuation', 'warehouse', null],
      ['valuation', 'category', '2026-11-30'],
    ]);
    expect(
      code(await handler.execute(new InventoryValuationQuery({ date: '2026-12-20', groupBy: 'category' }))),
    ).toBe('reports.invalid_date');
    expect(
      code(await handler.execute(new InventoryValuationQuery({ date: '2026-02-30', groupBy: 'category' }))),
    ).toBe('reports.invalid_date');
    expect(
      code(await handler.execute(new InventoryValuationQuery({ date: '2026-11-30', groupBy: 'warehouse' }))),
    ).toBe('reports.warehouse_needs_current');
  });

  it('inventario sin movimiento con la fecha de corte', async () => {
    const handler = new DeadStockHandler(source, clock);
    expect(
      value(await handler.execute(new DeadStockQuery({ days: null, page: 1, pageSize: 20 }))),
    ).toMatchObject({
      days: 90,
      cutoff: '2026-09-20',
      page: 1,
      pageSize: 20,
    });
    expect(source.calls).toEqual([['deadStock', '2026-09-20', 1, 20]]);
    expect(code(await handler.execute(new DeadStockQuery({ days: 5, page: 1, pageSize: 20 })))).toBe(
      'reports.invalid_days',
    );
  });

  it('IGV del periodo', async () => {
    const handler = new IgvReportHandler(source, clock);
    const report = value(await handler.execute(new IgvReportQuery('2026-11')));
    expect(report).toMatchObject({
      period: '2026-11',
      from: '2026-11-01',
      to: '2026-11-30',
      pendingSunat: 2,
      settlement: { igvPayableCents: 900 },
    });
    expect(source.calls).toEqual([
      ['salesTax', { period: '2026-11', from: '2026-11-01', to: '2026-11-30' }],
      ['purchaseTax', '2026-11'],
    ]);
    expect(code(await handler.execute(new IgvReportQuery('2027-01')))).toBe('reports.invalid_period');
  });

  it('mermas y desmedros del año', async () => {
    const handler = new LossReportHandler(source, clock);
    expect(value(await handler.execute(new LossReportQuery(null)))).toMatchObject({
      year: 2026,
      desmedroLimitCents: 5_500_000,
      notaryRequired: false,
    });
    expect(source.calls).toEqual([
      ['losses', 2026],
      ['uitCents', 2026],
    ]);
    expect(code(await handler.execute(new LossReportQuery(2030)))).toBe('reports.invalid_year');
  });
});

import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { type DeadStockReport, reportTabs } from '@/features/reports/reports';
import { formatDate, formatMoney } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Inventario sin movimiento' };

const DAYS = [
  { value: '30', label: '30 días' },
  { value: '90', label: '90 días' },
  { value: '180', label: '180 días' },
  { value: '365', label: '1 año' },
];

export default async function DeadStockPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:reports.read');
  const query = listQuery('/reportes/sin-movimiento', await searchParams, ['days']);
  const days =
    oneOf(
      query.values.days,
      DAYS.map((option) => option.value),
    ) ?? '90';
  const result = await loadOrProblem(() =>
    apiFetch<DeadStockReport>(
      'erp',
      withQuery('/reports/dead-stock', { days, page: query.page, pageSize: 50 }),
    ),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Reportes"
        description="SKU con stock que entraron antes del corte y no tuvieron salidas por venta desde entonces."
      />
      <LinkTabs label="Reportes" tabs={reportTabs('/reportes/sin-movimiento')} />
      <FilterChips
        label="Sin ventas en"
        options={DAYS}
        current={days}
        href={(value) => query.href({ days: value })}
        allLabel={null}
      />
      {!result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <>
          <p className="text-sm">
            Desde el {formatDate(result.value.cutoff)}: {result.value.total} SKU por{' '}
            <span className="font-medium">{formatMoney(result.value.valueCents)}</span>.
          </p>
          <RecordTable
            rows={result.value.items}
            rowKey={(item) => item.variantId}
            empty="Todo el stock se movió en este plazo."
            columns={[
              {
                header: 'SKU',
                cell: (item) => (
                  <Link
                    href={`/inventario/stock/${item.variantId}`}
                    className="font-mono text-xs underline-offset-4 hover:underline"
                  >
                    {item.sku}
                  </Link>
                ),
              },
              { header: 'Producto', cell: (item) => item.description },
              { header: 'Categoría', cell: (item) => item.category ?? '—' },
              { header: 'Primera entrada', cell: (item) => formatDate(item.firstEntryAt) },
              {
                header: 'Última venta',
                cell: (item) => (item.lastSaleAt === null ? 'Nunca' : formatDate(item.lastSaleAt)),
              },
              { header: 'Unidades', align: 'right', cell: (item) => item.units },
              { header: 'Valor', align: 'right', cell: (item) => formatMoney(item.valueCents) },
            ]}
          />
          <Pagination
            page={result.value.page}
            pageSize={result.value.pageSize}
            total={result.value.total}
            href={(page) => query.href({ page })}
          />
        </>
      )}
    </div>
  );
}

import type { Metadata } from 'next';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { VALUATION_GROUPS, type ValuationReport, dateParam, reportTabs } from '@/features/reports/reports';
import { formatDate, formatMoney, formatPercent } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Valorización del inventario' };

export default async function ValuationPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:reports.read');
  const query = listQuery('/reportes/valorizacion', await searchParams, ['date', 'groupBy']);
  const { values } = query;
  const date = dateParam(values.date);
  const groupBy =
    date !== undefined
      ? 'category'
      : (oneOf(
          values.groupBy,
          VALUATION_GROUPS.map((group) => group.value),
        ) ?? 'category');
  const result = await loadOrProblem(() =>
    apiFetch<ValuationReport>('erp', withQuery('/reports/inventory-valuation', { date, groupBy })),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Reportes"
        description="Existencias al costo promedio ponderado de la empresa: la actual o al cierre de un día (solo por categoría)."
      />
      <LinkTabs label="Reportes" tabs={reportTabs('/reportes/valorizacion')} />
      <QueryForm
        path="/reportes/valorizacion"
        fields={[{ name: 'date', label: 'Al cierre del día', type: 'date' }]}
        values={values}
        keep={{ groupBy: values.groupBy }}
      />
      {date === undefined && (
        <FilterChips
          label="Agrupar por"
          options={[...VALUATION_GROUPS]}
          current={groupBy}
          href={(value) => query.href({ groupBy: value })}
          allLabel={null}
        />
      )}
      {!result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <>
          <p className="text-sm">
            {result.value.date === null ? 'Ahora' : `Al cierre del ${formatDate(result.value.date)}`}:{' '}
            <span className="font-medium">{formatMoney(result.value.total.valueCents)}</span> en{' '}
            {result.value.total.units} unidades de {result.value.total.skus} SKU.
          </p>
          <RecordTable
            rows={result.value.rows}
            rowKey={(row) => row.key}
            empty="No hay existencias."
            columns={[
              { header: groupBy === 'warehouse' ? 'Almacén' : 'Categoría', cell: (row) => row.label },
              { header: 'SKU', align: 'right', cell: (row) => row.skus },
              { header: 'Unidades', align: 'right', cell: (row) => row.units },
              { header: 'Valor', align: 'right', cell: (row) => formatMoney(row.valueCents) },
              { header: 'Participación', align: 'right', cell: (row) => formatPercent(row.sharePercent) },
            ]}
          />
        </>
      )}
    </div>
  );
}

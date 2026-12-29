import type { Metadata } from 'next';
import { DetailList } from '@/components/detail-list';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type SalesReport, SALES_GROUPS, dateParam, reportTabs } from '@/features/reports/reports';
import { formatDate, formatMoney, formatPercent } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Ventas y margen' };

export default async function SalesReportPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:reports.read');
  const query = listQuery('/reportes', await searchParams, ['from', 'to', 'groupBy']);
  const { values } = query;
  const groupBy =
    oneOf(
      values.groupBy,
      SALES_GROUPS.map((group) => group.value),
    ) ?? 'day';
  const result = await loadOrProblem(() =>
    apiFetch<SalesReport>(
      'erp',
      withQuery('/reports/sales', { from: dateParam(values.from), to: dateParam(values.to), groupBy }),
    ),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Reportes"
        description="Consultas en línea sobre los pedidos de venta de todos los canales, sin los anulados."
      />
      <LinkTabs label="Reportes" tabs={reportTabs('/reportes')} />
      <QueryForm
        path="/reportes"
        fields={[
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
        keep={{ groupBy: values.groupBy }}
      />
      <FilterChips
        label="Agrupar por"
        options={[...SALES_GROUPS]}
        current={groupBy}
        href={(value) => query.href({ groupBy: value })}
        allLabel={null}
      />
      {!result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <SalesBody report={result.value} />
      )}
    </div>
  );
}

function SalesBody({ report }: { readonly report: SalesReport }) {
  const { totals } = report;
  return (
    <>
      <Section title={`Del ${formatDate(report.from)} al ${formatDate(report.to)}`}>
        <DetailList
          columns={4}
          items={[
            ['Pedidos', totals.orders],
            ['Cobrado con IGV y envío', formatMoney(totals.orderTotalCents)],
            [
              'Ticket promedio',
              totals.averageOrderCents === null ? '—' : formatMoney(totals.averageOrderCents),
            ],
            ['Unidades por pedido', totals.unitsPerOrder ?? '—'],
            ['Venta sin IGV', formatMoney(totals.netCents)],
            ['IGV', formatMoney(totals.igvCents)],
            ['Envío', formatMoney(totals.shippingCents)],
            ['Descuento', `${formatMoney(totals.discountCents)} (${formatPercent(totals.discountPercent)})`],
            ['Costo de lo despachado', formatMoney(totals.costCents)],
            ['Margen', `${formatMoney(totals.marginCents)} (${formatPercent(totals.marginPercent)})`],
            ['Unidades', `${totals.units}${totals.giftUnits > 0 ? ` + ${totals.giftUnits} de regalo` : ''}`],
            ['Devueltas', totals.returnedUnits],
            totals.unitsPendingCost > 0 && ['Sin despachar (sin costo aún)', `${totals.unitsPendingCost} u.`],
          ]}
        />
      </Section>
      <RecordTable
        rows={report.rows}
        rowKey={(row) => row.key}
        empty="No hay ventas en estas fechas."
        columns={[
          {
            header: SALES_GROUPS.find((group) => group.value === report.groupBy)?.label ?? 'Grupo',
            cell: (row) =>
              report.groupBy === 'day'
                ? formatDate(row.key)
                : report.groupBy === 'month'
                  ? row.key
                  : row.label,
          },
          { header: 'Pedidos', align: 'right', cell: (row) => row.orders },
          { header: 'Unidades', align: 'right', cell: (row) => row.units },
          { header: 'Descuento', align: 'right', cell: (row) => formatPercent(row.discountPercent) },
          { header: 'Venta sin IGV', align: 'right', cell: (row) => formatMoney(row.netCents) },
          { header: 'IGV', align: 'right', cell: (row) => formatMoney(row.igvCents) },
          { header: 'Costo', align: 'right', cell: (row) => formatMoney(row.costCents) },
          {
            header: 'Margen',
            align: 'right',
            cell: (row) => (
              <div className="grid">
                <span>{formatMoney(row.marginCents)}</span>
                <span className="text-xs text-muted-foreground">{formatPercent(row.marginPercent)}</span>
              </div>
            ),
          },
        ]}
      />
      <p className="text-xs text-muted-foreground">
        El margen es de lo despachado (venta sin IGV menos el costo congelado al despachar, regalos
        incluidos); no descuenta la comisión de la pasarela ni el costo real del envío.
      </p>
    </>
  );
}

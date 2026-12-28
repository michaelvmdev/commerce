import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { RECONCILIATION_STATUS, type Reconciliation } from '@/features/store/payments/payments';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Conciliación con Culqi' };

export default async function ReconciliationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:payments.refund');
  const query = listQuery('/tienda/conciliaciones', await searchParams, ['status', 'from', 'to']);
  const { values } = query;
  const result = await apiFetch<Page<Reconciliation>>(
    'store',
    withQuery('/backoffice/payment-reconciliations', {
      status: oneOf(values.status, Object.keys(RECONCILIATION_STATUS)),
      from: values.from,
      to: values.to,
      page: query.page,
      pageSize: 31,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Conciliación con Culqi"
        description="Cada día se cruzan los cargos y devoluciones de Culqi con los de la tienda. Las diferencias se revisan y se dan por revisadas."
        actions={
          <ActionButton
            label="Conciliar un día"
            title="Conciliar un día con Culqi"
            description="Vuelve a cruzar el día con lo que informa Culqi ahora. Vacío: ayer."
            request={{ api: 'store', path: '/backoffice/payment-reconciliations' }}
            fields={[{ name: 'date', label: 'Día', kind: 'date' }]}
            redirect="/tienda/conciliaciones/{date}"
            success="Conciliación hecha"
          />
        }
      />
      <QueryForm
        path="/tienda/conciliaciones"
        fields={[
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(RECONCILIATION_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.date}
        empty="Todavía no hay conciliaciones."
        columns={[
          {
            header: 'Día',
            cell: (row) => (
              <Link
                href={`/tienda/conciliaciones/${row.date}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {formatDate(row.date)}
              </Link>
            ),
          },
          {
            header: 'Cobros (Culqi / tienda)',
            align: 'right',
            cell: (row) =>
              `${row.summary.gatewayCharges} · ${formatMoney(row.summary.gatewayChargesCents)} / ${row.summary.localCharges} · ${formatMoney(row.summary.localChargesCents)}`,
          },
          {
            header: 'Devoluciones (Culqi / tienda)',
            align: 'right',
            cell: (row) =>
              `${row.summary.gatewayRefunds} · ${formatMoney(row.summary.gatewayRefundsCents)} / ${row.summary.localRefunds} · ${formatMoney(row.summary.localRefundsCents)}`,
          },
          { header: 'Diferencias', align: 'right', cell: (row) => row.exceptions.length },
          { header: 'Estado', cell: (row) => <StatusBadge map={RECONCILIATION_STATUS} value={row.status} /> },
          { header: 'Última corrida', cell: (row) => formatDateTime(row.lastRunAt) },
        ]}
      />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { CHANNEL, ORDER_STATUS } from '@/features/sales/labels';
import type { SalesOrderRow } from '@/features/sales/types';
import { formatDateTime, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Pedidos de venta' };

export default async function SalesOrdersPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:sales.read');
  const query = listQuery('/ventas', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<SalesOrderRow>>(
    'erp',
    withQuery('/sales/orders', {
      q: values.q,
      status: oneOf(values.status, Object.keys(ORDER_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Pedidos de venta"
        description="Pedidos de todos los canales: la tienda online, la venta directa y los marketplaces."
      />
      <QueryForm
        path="/ventas"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Número, cliente o documento' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(ORDER_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay pedidos con estos filtros."
        columns={[
          {
            header: 'Pedido',
            cell: (row) => (
              <Link href={`/ventas/${row.id}`} className="font-medium underline-offset-4 hover:underline">
                {row.number}
              </Link>
            ),
          },
          { header: 'Canal', cell: (row) => <StatusBadge map={CHANNEL} value={row.channel} /> },
          { header: 'Cliente', cell: (row) => row.customerName ?? '—' },
          {
            header: 'Total',
            align: 'right',
            cell: (row) => <span className="tabular-nums">{formatMoney(row.totalCents, row.currency)}</span>,
          },
          {
            header: 'Estado',
            cell: (row) => (
              <div className="flex flex-wrap gap-1">
                <StatusBadge map={ORDER_STATUS} value={row.status} />
                {row.pendingAllocation > 0 && row.status !== 'cancelled' && (
                  <StatusBadge map={{ pending: ['Sin almacén', 'warning'] }} value="pending" />
                )}
              </div>
            ),
          },
          { header: 'Fecha', cell: (row) => formatDateTime(row.placedAt) },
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

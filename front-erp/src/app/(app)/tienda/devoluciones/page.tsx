import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { STORE_RETURN_STATUS, type StoreReturnRow } from '@/features/store/returns/returns';
import { formatDateTime, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Devoluciones de la tienda' };

export default async function StoreReturnsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:orders.read');
  const query = listQuery('/tienda/devoluciones', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<StoreReturnRow>>(
    'store',
    withQuery('/backoffice/returns', {
      q: values.q,
      status: oneOf(values.status, Object.keys(STORE_RETURN_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Devoluciones de la tienda"
        description="Solicitudes de los clientes sobre lo entregado: se aprueban, el almacén las inspecciona y se reembolsa lo aceptado."
      />
      <QueryForm
        path="/tienda/devoluciones"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Número, pedido, cliente o correo' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(STORE_RETURN_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay devoluciones con estos filtros."
        columns={[
          {
            header: 'Devolución',
            cell: (row) => (
              <Link
                href={`/tienda/devoluciones/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                #{row.number}
              </Link>
            ),
          },
          {
            header: 'Pedido',
            cell: (row) => (
              <Link href={`/tienda/pedidos/${row.orderId}`} className="underline-offset-4 hover:underline">
                #{row.orderNumber}
              </Link>
            ),
          },
          {
            header: 'Cliente',
            cell: (row) => (
              <div>
                <div>{row.customerName}</div>
                <div className="text-xs text-muted-foreground">{row.email}</div>
              </div>
            ),
          },
          { header: 'Motivo', cell: (row) => row.reasonName },
          {
            header: 'Reembolso',
            align: 'right',
            cell: (row) => (
              <span className="tabular-nums">
                {formatMoney(row.approvedRefundCents ?? row.estimatedRefundCents)}
                {row.approvedRefundCents === null && (
                  <span className="text-xs text-muted-foreground"> estimado</span>
                )}
              </span>
            ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={STORE_RETURN_STATUS} value={row.status} /> },
          { header: 'Pedida', cell: (row) => formatDateTime(row.createdAt) },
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

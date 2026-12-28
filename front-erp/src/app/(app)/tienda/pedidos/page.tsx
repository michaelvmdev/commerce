import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  FULFILLMENT_STATUS,
  PAYMENT_STATUS,
  STORE_ORDER_STATUS,
  type StoreOrderSummary,
} from '@/features/store/orders/orders';
import { formatDateTime, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Pedidos de la tienda' };

export default async function StoreOrdersPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission(['ecommerce:orders.read', 'ecommerce:orders.manage']);
  const query = listQuery('/tienda/pedidos', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<StoreOrderSummary>>(
    'store',
    withQuery('/backoffice/orders', {
      q: values.q,
      status: oneOf(values.status, Object.keys(STORE_ORDER_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Pedidos de la tienda"
        description="Lo que ve el cliente: pago, envío, comprobantes e historial."
      />
      <QueryForm
        path="/tienda/pedidos"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Número o correo' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(STORE_ORDER_STATUS)}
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
              <Link
                href={`/tienda/pedidos/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                #{row.number}
              </Link>
            ),
          },
          {
            header: 'Cliente',
            cell: (row) => (
              <div className="grid">
                <span>{row.customerName}</span>
                <span className="text-xs text-muted-foreground">{row.email}</span>
              </div>
            ),
          },
          { header: 'Ítems', align: 'right', cell: (row) => row.itemCount },
          {
            header: 'Total',
            align: 'right',
            cell: (row) => <span className="tabular-nums">{formatMoney(row.totalCents)}</span>,
          },
          {
            header: 'Estado',
            cell: (row) => (
              <div className="flex flex-wrap gap-1">
                <StatusBadge map={STORE_ORDER_STATUS} value={row.status} />
                {row.status !== 'pending_payment' && row.status !== 'cancelled' && (
                  <>
                    <StatusBadge map={PAYMENT_STATUS} value={row.paymentStatus} />
                    <StatusBadge map={FULFILLMENT_STATUS} value={row.fulfillmentStatus} />
                  </>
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

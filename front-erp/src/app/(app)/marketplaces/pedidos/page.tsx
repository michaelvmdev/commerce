import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  type MarketplaceAccount,
  type MarketplaceOrderRow,
  ORDER_SOURCE,
  ORDER_STATUS,
  ORDER_STATUSES,
  marketplacesTabs,
} from '@/features/marketplaces/marketplaces';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Pedidos de marketplaces' };

export default async function MarketplaceOrdersPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:marketplaces.read');
  const query = listQuery('/marketplaces/pedidos', await searchParams, ['q', 'status', 'accountId']);
  const status = oneOf(query.values.status, ORDER_STATUSES);
  const accounts = await apiFetch<MarketplaceAccount[]>('erp', '/marketplaces/accounts');
  const accountId = oneOf(
    query.values.accountId,
    accounts.map((account) => account.id),
  );
  const page = await apiFetch<Page<MarketplaceOrderRow>>(
    'erp',
    withQuery('/marketplaces/orders', {
      q: query.values.q,
      status,
      accountId,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Marketplaces"
        description="Pedidos importados o registrados a mano; los fallidos se reintentan solos hasta 10 veces."
      />
      <LinkTabs label="Marketplaces" tabs={marketplacesTabs('orders')} />
      <QueryForm
        path="/marketplaces/pedidos"
        values={query.values}
        keep={{ status }}
        fields={[
          { name: 'q', label: 'Buscar', placeholder: 'N.º del marketplace o MKT-' },
          {
            name: 'accountId',
            label: 'Cuenta',
            type: 'select',
            options: accounts.map((account) => ({
              value: account.id,
              label: `${account.code} · ${account.name}`,
            })),
          },
        ]}
      />
      <FilterChips
        label="Estado"
        options={ORDER_STATUSES.map((value) => ({ value, label: labelOf(ORDER_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(order) => order.id}
        empty="No hay pedidos con esos filtros."
        columns={[
          {
            header: 'Pedido',
            cell: (order) => (
              <div className="grid">
                <Link
                  href={`/marketplaces/pedidos/${order.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {order.account.code} · {order.externalOrderId}
                </Link>
                <span className="text-xs text-muted-foreground">{labelOf(ORDER_SOURCE, order.source)}</span>
              </div>
            ),
          },
          { header: 'Fecha', cell: (order) => formatDateTime(order.placedAt) },
          { header: 'Comprador', cell: (order) => order.buyerName ?? '—' },
          { header: 'Total', align: 'right', cell: (order) => formatMoney(order.totalCents) },
          {
            header: 'Pedido de venta',
            cell: (order) =>
              order.salesOrder ? (
                <Link
                  href={`/ventas/${order.salesOrder.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {order.salesOrder.number}
                </Link>
              ) : (
                '—'
              ),
          },
          {
            header: 'Estado',
            cell: (order) => (
              <div className="grid">
                <StatusBadge map={ORDER_STATUS} value={order.status} />
                {order.lastError && order.status === 'failed' && (
                  <span className="max-w-xs text-xs text-destructive">{order.lastError}</span>
                )}
              </div>
            ),
          },
        ]}
      />
      <Pagination
        page={page.page}
        pageSize={page.pageSize}
        total={page.total}
        href={(next) => query.href({ page: next })}
      />
    </div>
  );
}

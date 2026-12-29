import type { Metadata } from 'next';
import Link from 'next/link';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { ACCOUNT_STATUS, type LoyaltyAccountRow, customersTabs } from '@/features/store/customers/customers';
import { formatDateTime } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cuentas de puntos' };

export default async function LoyaltyAccountsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:loyalty.manage');
  const query = listQuery('/tienda/clientes/puntos/cuentas', await searchParams, ['q']);
  const page = await apiFetch<Page<LoyaltyAccountRow>>(
    'store',
    withQuery('/backoffice/loyalty/accounts', { q: query.values.q, page: query.page, pageSize: 20 }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader title="Clientes" description="Saldo de puntos de cada cliente." />
      <LinkTabs label="Clientes" tabs={customersTabs('accounts', user.permissions)} />
      <QueryForm
        path="/tienda/clientes/puntos/cuentas"
        values={query.values}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Correo o nombre' }]}
      />
      <RecordTable
        rows={page.items}
        rowKey={(account) => account.customerId}
        empty="No hay cuentas de puntos."
        columns={[
          {
            header: 'Cliente',
            cell: (account) => (
              <div className="grid">
                <Link
                  href={`/tienda/clientes/puntos/cuentas/${account.customerId}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {account.name || account.email}
                </Link>
                <span className="text-xs text-muted-foreground">{account.email}</span>
              </div>
            ),
          },
          {
            header: 'Saldo',
            align: 'right',
            cell: (account) => new Intl.NumberFormat('es-PE').format(account.balance),
          },
          { header: 'Actualizado', cell: (account) => formatDateTime(account.updatedAt) },
          {
            header: 'Estado',
            cell: (account) => <StatusBadge map={ACCOUNT_STATUS} value={account.status} />,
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

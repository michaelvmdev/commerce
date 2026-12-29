import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  type MarketplaceAccount,
  PROVIDER,
  accountFields,
  marketplacesTabs,
} from '@/features/marketplaces/marketplaces';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Marketplaces' };

const ACTIVE = { true: ['Activa', 'success'], false: ['Inactiva', 'outline'] } as const;

export default async function MarketplaceAccountsPage() {
  const user = await requirePermission('erp:marketplaces.read');
  const canManage = hasPermission(user.permissions, 'erp:marketplaces.manage');
  const accounts = await apiFetch<MarketplaceAccount[]>('erp', '/marketplaces/accounts');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Marketplaces"
        description="Cuentas de vendedor: la oferta es el stock en línea menos un colchón, al precio de su lista; los pedidos pasan a pedido de venta MKT- con su comprobante y la cuenta por cobrar al marketplace."
        actions={
          canManage && (
            <div className="flex flex-wrap gap-2">
              <ActionButton
                label="Sincronizar ahora"
                variant="outline"
                description="Trae los pedidos, procesa los pendientes, envía la oferta e informa los despachos (también corre cada 5 min)."
                request={{ api: 'erp', path: '/marketplaces/sync', noBody: true }}
                success="Sincronización terminada"
              />
              <ActionButton
                label="Nueva cuenta"
                title="Nueva cuenta de marketplace"
                request={{ api: 'erp', path: '/marketplaces/accounts' }}
                fields={accountFields()}
                redirect="/marketplaces/cuentas/{id}"
                success="Cuenta creada"
              />
            </div>
          )
        }
      />
      <LinkTabs label="Marketplaces" tabs={marketplacesTabs('accounts')} />
      <RecordTable
        rows={accounts}
        rowKey={(account) => account.id}
        empty="Todavía no hay cuentas de marketplace."
        columns={[
          {
            header: 'Cuenta',
            cell: (account) => (
              <div className="grid">
                <Link
                  href={`/marketplaces/cuentas/${account.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {account.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{account.code}</span>
              </div>
            ),
          },
          {
            header: 'Marketplace',
            cell: (account) => (
              <div className="grid">
                <span>{labelOf(PROVIDER, account.provider)}</span>
                {!account.hasAdapter && <span className="text-xs text-muted-foreground">Pedidos a mano</span>}
              </div>
            ),
          },
          {
            header: 'Publicaciones',
            cell: (account) =>
              `${account.listings.total}${account.listings.failed > 0 ? ` · ${account.listings.failed} fallidas` : ''}${account.listings.paused > 0 ? ` · ${account.listings.paused} pausadas` : ''}`,
          },
          {
            header: 'Pedidos',
            cell: (account) =>
              account.orders.failed > 0 || account.orders.toReport > 0
                ? `${account.orders.failed} fallidos · ${account.orders.toReport} por informar`
                : 'Al día',
          },
          { header: 'Última sincronización', cell: (account) => formatDateTime(account.lastOrderSyncAt) },
          {
            header: 'Estado',
            cell: (account) => <StatusBadge map={ACTIVE} value={String(account.isActive)} />,
          },
        ]}
      />
    </div>
  );
}

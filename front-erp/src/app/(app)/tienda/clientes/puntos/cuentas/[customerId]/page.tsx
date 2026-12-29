import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ACCOUNT_STATUS,
  ADJUST_FIELDS,
  COUPON_STATUS,
  type LoyaltyAccount,
  type LoyaltyTransaction,
  TRANSACTION_TYPE,
} from '@/features/store/customers/customers';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Puntos del cliente' };

const points = (value: number) => new Intl.NumberFormat('es-PE').format(value);

const AUTHOR: Record<string, string> = { customer: 'Cliente', staff: 'Personal', system: 'Sistema' };

export default async function LoyaltyAccountPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ customerId: string }>;
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:loyalty.manage');
  const { customerId } = await params;
  const path = `/backoffice/loyalty/accounts/${customerId}`;
  const account = await loadOrNotFound(() => apiFetch<LoyaltyAccount>('store', path));
  if (account === null) notFound();
  const query = listQuery(`/tienda/clientes/puntos/cuentas/${customerId}`, await searchParams, []);
  const transactions = await apiFetch<Page<LoyaltyTransaction>>(
    'store',
    withQuery(`${path}/transactions`, { page: query.page, pageSize: 20 }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title={account.customer.name || account.customer.email}
        description={account.customer.email}
        back={{ href: '/tienda/clientes/puntos/cuentas', label: 'Cuentas de puntos' }}
        badge={<StatusBadge map={ACCOUNT_STATUS} value={account.status} />}
        actions={
          <ActionButton
            label="Ajustar puntos"
            title="Ajuste de puntos"
            description="Una suma forma un lote con el vencimiento del programa; una resta no deja la cuenta debajo de cero."
            request={{ api: 'store', path: `${path}/adjustments` }}
            fields={ADJUST_FIELDS}
            success="Puntos ajustados"
          />
        }
      />
      <Section title="Saldo">
        <DetailList
          columns={3}
          items={[
            ['Saldo', `${points(account.balance)} puntos`],
            ['Canjeable', `${points(account.spendable)} puntos`],
            ['Por llegar', `${points(account.pending.points)} puntos`],
            account.expiringSoon.length > 0 && [
              'Vencen pronto',
              account.expiringSoon
                .map((lot) => `${points(lot.points)} el ${formatDate(lot.expiresAt)}`)
                .join(' · '),
            ],
          ]}
        />
      </Section>
      {account.pending.orders.length > 0 && (
        <Section
          title="Por llegar"
          description="Se acreditan cuando el pedido se cierra (vence el plazo de devolución)."
        >
          <RecordTable
            rows={account.pending.orders}
            rowKey={(order) => order.orderId}
            empty=""
            columns={[
              {
                header: 'Pedido',
                cell: (order) => (
                  <Link
                    href={`/tienda/pedidos/${order.orderId}`}
                    className="underline-offset-4 hover:underline"
                  >
                    N.º {order.orderNumber}
                  </Link>
                ),
              },
              { header: 'Pagado', cell: (order) => formatDateTime(order.paidAt) },
              { header: 'Puntos', align: 'right', cell: (order) => points(order.points) },
            ]}
          />
        </Section>
      )}
      <Section title="Cupones canjeados">
        <RecordTable
          rows={account.coupons}
          rowKey={(coupon) => coupon.id}
          empty="No canjeó puntos."
          columns={[
            { header: 'Código', cell: (coupon) => <span className="font-mono">{coupon.code}</span> },
            { header: 'Puntos', align: 'right', cell: (coupon) => points(coupon.points) },
            { header: 'Valor', align: 'right', cell: (coupon) => formatMoney(coupon.valueCents) },
            { header: 'Creado', cell: (coupon) => formatDateTime(coupon.createdAt) },
            { header: 'Vence', cell: (coupon) => formatDateTime(coupon.expiresAt) },
            { header: 'Estado', cell: (coupon) => <StatusBadge map={COUPON_STATUS} value={coupon.status} /> },
          ]}
        />
      </Section>
      <Section title="Movimientos">
        <RecordTable
          rows={transactions.items}
          rowKey={(transaction) => transaction.id}
          empty="Sin movimientos."
          columns={[
            { header: 'Fecha', cell: (transaction) => formatDateTime(transaction.createdAt) },
            {
              header: 'Tipo',
              cell: (transaction) => <StatusBadge map={TRANSACTION_TYPE} value={transaction.type} />,
            },
            {
              header: 'Detalle',
              cell: (transaction) =>
                [
                  transaction.reason,
                  transaction.orderNumber && `Pedido N.º ${transaction.orderNumber}`,
                  transaction.couponCode && `Cupón ${transaction.couponCode}`,
                  transaction.expiresAt && `vence el ${formatDate(transaction.expiresAt)}`,
                ]
                  .filter(Boolean)
                  .join(' · ') || '—',
            },
            {
              header: 'Por',
              cell: (transaction) => AUTHOR[transaction.createdByType] ?? transaction.createdByType,
            },
            {
              header: 'Puntos',
              align: 'right',
              cell: (transaction) => `${transaction.points > 0 ? '+' : ''}${points(transaction.points)}`,
            },
            { header: 'Saldo', align: 'right', cell: (transaction) => points(transaction.balanceAfter) },
          ]}
        />
        <Pagination
          page={transactions.page}
          pageSize={transactions.pageSize}
          total={transactions.total}
          href={(next) => query.href({ page: next })}
        />
      </Section>
    </div>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { BILLING_STATUS } from '@/features/billing/labels';
import { type MarketplaceOrder, ORDER_SOURCE, ORDER_STATUS } from '@/features/marketplaces/marketplaces';
import { formatDateTime, formatMoney } from '@/lib/format';
import { PSP_STATUS } from '@/features/receivables/receivables';
import { DOC_TYPE } from '@/features/sales/labels';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Pedido de marketplace' };

export default async function MarketplaceOrderPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:marketplaces.read');
  const canManage = hasPermission(user.permissions, 'erp:marketplaces.manage');
  const { id } = await params;
  const order = await loadOrNotFound(() => apiFetch<MarketplaceOrder>('erp', `/marketplaces/orders/${id}`));
  if (order === null) notFound();
  const path = `/marketplaces/orders/${order.id}`;
  const canRetry = order.status === 'received' || order.status === 'failed';

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`${order.account.code} · ${order.externalOrderId}`}
        description={`${labelOf(ORDER_SOURCE, order.source)} · ${formatDateTime(order.placedAt)}`}
        back={{ href: '/marketplaces/pedidos', label: 'Pedidos' }}
        badge={<StatusBadge map={ORDER_STATUS} value={order.status} />}
        actions={
          canManage && (
            <div className="flex flex-wrap gap-2">
              {canRetry && (
                <ActionButton
                  label="Reintentar"
                  variant="outline"
                  request={{ api: 'erp', path: `${path}/retry`, noBody: true }}
                  success="Pedido procesado"
                />
              )}
              {order.status !== 'cancelled' && (
                <ActionButton
                  label="Cancelar"
                  variant="destructive"
                  title="Cancelar el pedido"
                  description="Libera el stock, emite la nota de crédito y acredita la cuenta por cobrar. Si ya se despachó, no se puede."
                  request={{ api: 'erp', path: `${path}/cancel` }}
                  fields={[
                    {
                      name: 'reason',
                      label: 'Motivo',
                      kind: 'textarea',
                      required: true,
                      minLength: 3,
                      maxLength: 250,
                    },
                  ]}
                  success="Pedido cancelado"
                />
              )}
            </div>
          )
        }
      />
      <Section title="Pedido">
        <DetailList
          columns={3}
          items={[
            ['Comprador', order.buyerName ?? '—'],
            ['Total', formatMoney(order.totalCents)],
            [
              'Pedido de venta',
              order.salesOrder ? (
                <Link
                  key="so"
                  href={`/ventas/${order.salesOrder.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {order.salesOrder.number}
                </Link>
              ) : (
                '—'
              ),
            ],
            ['Intentos', order.attempts],
            canRetry && ['Próximo intento', formatDateTime(order.nextAttemptAt)],
            order.lastError !== null && ['Último error', order.lastError],
            ['Despacho informado', formatDateTime(order.shipmentReportedAt)],
            order.cancelledAt !== null && ['Cancelado', formatDateTime(order.cancelledAt)],
            order.cancelReason !== null && ['Motivo', order.cancelReason],
            order.receivable !== null && [
              'Cuenta por cobrar',
              `${formatMoney(order.receivable.balanceCents)} de ${formatMoney(order.receivable.totalCents)} (${labelOf(PSP_STATUS, order.receivable.status).toLowerCase()})`,
            ],
          ]}
        />
      </Section>
      <Section title="Comprobantes">
        <RecordTable
          rows={order.invoices}
          rowKey={(invoice) => invoice.id}
          empty="Sin comprobantes todavía."
          columns={[
            {
              header: 'Número',
              cell: (invoice) => (
                <Link
                  href={`/facturacion/${invoice.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {invoice.number}
                </Link>
              ),
            },
            { header: 'Tipo', cell: (invoice) => labelOf(DOC_TYPE, invoice.docType) },
            {
              header: 'Estado',
              cell: (invoice) => <StatusBadge map={BILLING_STATUS} value={invoice.status} />,
            },
          ]}
        />
      </Section>
      <Section title="Datos recibidos" description="Foto del pedido tal como llegó del marketplace.">
        <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">
          {JSON.stringify(order.payload, null, 2)}
        </pre>
      </Section>
    </div>
  );
}

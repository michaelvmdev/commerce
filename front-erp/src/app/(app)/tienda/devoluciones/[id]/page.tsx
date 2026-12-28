import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { REFUND_STATUS } from '@/features/store/payments/payments';
import {
  ITEM_CONDITION,
  STORE_RETURN_STATUS,
  type StoreReturnDetail,
} from '@/features/store/returns/returns';
import { formatDateTime, formatMoney } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Devolución de la tienda' };

export default async function StoreReturnPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('ecommerce:orders.read');
  const { id } = await params;
  const path = `/backoffice/returns/${encodeURIComponent(id)}`;
  const item = await loadOrNotFound(() => apiFetch<StoreReturnDetail>('store', path));
  if (item === null) notFound();
  const canManage = hasPermission(user.permissions, 'ecommerce:returns.manage');
  const canRefund = hasPermission(user.permissions, 'ecommerce:payments.refund');
  const version = { version: item.version };
  const refundable =
    item.status === 'inspected' &&
    (item.approvedRefundCents ?? 0) > 0 &&
    (item.refund === null || item.refund.status === 'failed');

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/tienda/devoluciones', label: 'Devoluciones de la tienda' }}
        title={`Devolución #${item.number}`}
        badge={<StatusBadge map={STORE_RETURN_STATUS} value={item.status} />}
        description={`${item.customerName} · ${item.email} · pedida el ${formatDateTime(item.createdAt)}`}
        actions={
          <>
            <Link href={`/tienda/pedidos/${item.orderId}`} className="self-center text-sm underline">
              Pedido #{item.orderNumber}
            </Link>
            {canManage && item.status === 'requested' && (
              <>
                <ActionButton
                  label="Aprobar"
                  request={{ api: 'store', path: `${path}/approve`, body: version }}
                  confirm={{
                    title: '¿Aprobar la devolución?',
                    description:
                      'El cliente recibe las instrucciones y el ERP abre la recepción en el almacén.',
                  }}
                  success="Devolución aprobada"
                />
                <ActionButton
                  label="Rechazar"
                  variant="destructive"
                  submitLabel="Rechazar la devolución"
                  request={{ api: 'store', path: `${path}/reject`, body: version }}
                  fields={[
                    {
                      name: 'reason',
                      label: 'Motivo para el cliente',
                      kind: 'textarea',
                      required: true,
                      minLength: 3,
                      maxLength: 500,
                    },
                  ]}
                  success="Devolución rechazada"
                />
              </>
            )}
            {canRefund && refundable && (
              <ActionButton
                label={item.refund?.status === 'failed' ? 'Reintentar reembolso' : 'Reembolsar'}
                request={{ api: 'store', path: `${path}/refund`, body: version }}
                confirm={{
                  title: `¿Reembolsar ${formatMoney(item.approvedRefundCents ?? 0)}?`,
                  description:
                    'Culqi devuelve el monto aprobado en la inspección; el ERP emite la nota de crédito.',
                }}
                success="Reembolso pedido a Culqi"
              />
            )}
          </>
        }
      />
      {item.rejectionReason && (
        <p className="text-sm text-muted-foreground">Motivo del rechazo: {item.rejectionReason}</p>
      )}
      <Section title="Productos">
        <RecordTable
          rows={item.items}
          rowKey={(line) => line.id}
          columns={[
            { header: 'SKU', cell: (line) => <span className="font-mono text-xs">{line.sku}</span> },
            {
              header: 'Producto',
              cell: (line) => (
                <div className="grid">
                  <span>{line.productTitle}</span>
                  {line.variantTitle && (
                    <span className="text-xs text-muted-foreground">{line.variantTitle}</span>
                  )}
                </div>
              ),
            },
            { header: 'Cantidad', align: 'right', cell: (line) => line.quantity },
            {
              header: 'Inspección',
              cell: (line) =>
                line.condition === null ? (
                  '—'
                ) : (
                  <div className="grid gap-1">
                    <span className="flex gap-1">
                      <StatusBadge map={ITEM_CONDITION} value={line.condition} />
                      <StatusBadge
                        map={{ yes: ['Aceptado', 'success'], no: ['Rechazado', 'destructive'] }}
                        value={line.accepted ? 'yes' : 'no'}
                      />
                    </span>
                    {line.inspectionNotes && (
                      <span className="text-xs text-muted-foreground">{line.inspectionNotes}</span>
                    )}
                  </div>
                ),
            },
            { header: 'Reembolso', align: 'right', cell: (line) => formatMoney(line.refundCents) },
          ]}
        />
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Solicitud">
          <DetailList
            columns={2}
            items={[
              ['Motivo', item.reason.name],
              ['Envío de vuelta', item.reason.storePaysShipping ? 'Lo paga la tienda' : 'Lo paga el cliente'],
              item.comment ? ['Comentario del cliente', item.comment] : null,
              ['Estimado', formatMoney(item.estimatedRefundCents)],
              item.shippingRefundCents > 0 && ['Envío devuelto', formatMoney(item.shippingRefundCents)],
              item.approvedRefundCents !== null && [
                'Aprobado en la inspección',
                formatMoney(item.approvedRefundCents),
              ],
              item.refund && [
                'Reembolso',
                <StatusBadge key="refund" map={REFUND_STATUS} value={item.refund.status} />,
              ],
            ]}
          />
        </Section>
        <Section title="Seguimiento">
          <DetailList
            columns={2}
            items={[
              ['Recepción en el ERP', item.receiptNumber ?? '—'],
              ['Aprobada', item.approvedAt ? formatDateTime(item.approvedAt) : '—'],
              item.rejectedAt !== null && ['Rechazada', formatDateTime(item.rejectedAt)],
              item.cancelledAt !== null && ['Desistida', formatDateTime(item.cancelledAt)],
              ['Llegó al almacén', item.receivedAt ? formatDateTime(item.receivedAt) : '—'],
              ['Inspeccionada', item.inspectedAt ? formatDateTime(item.inspectedAt) : '—'],
              ['Reembolsada', item.resolvedAt ? formatDateTime(item.resolvedAt) : '—'],
            ]}
          />
        </Section>
      </div>
    </div>
  );
}

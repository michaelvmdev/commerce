import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  DESTINATION,
  RECEIPT_STATUS,
  type ReturnReceipt,
  inspectionFields,
} from '@/features/returns/returns';
import { ITEM_CONDITION } from '@/features/store/returns/returns';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Recepción de devolución' };

export default async function ReturnReceiptPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:sales.read');
  const { id } = await params;
  const receipt = await loadOrNotFound(() =>
    apiFetch<ReturnReceipt>('erp', `/returns/${encodeURIComponent(id)}`),
  );
  if (receipt === null) notFound();
  const canInspect = hasPermission(user.permissions, 'erp:returns.inspect');

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/devoluciones', label: 'Recepción de devoluciones' }}
        title={`Devolución ${receipt.number}`}
        badge={<StatusBadge map={RECEIPT_STATUS} value={receipt.status} />}
        description={`${receipt.customer.name} · ${receipt.reason.name} · aprobada el ${formatDateTime(receipt.approvedAt)}`}
        actions={
          <>
            <Link href={`/ventas/${receipt.salesOrderId}`} className="self-center text-sm underline">
              Pedido {receipt.salesOrderNumber}
            </Link>
            {canInspect && receipt.status === 'awaiting' && (
              <ActionButton
                label="Registrar inspección"
                title={`Inspección de ${receipt.number}`}
                description="Una sola vez: lo aceptado entra al almacén (SUNAT 05) y la tienda reembolsa según el resultado."
                request={{
                  api: 'erp',
                  path: `/returns/${receipt.id}/inspection`,
                  body: { version: receipt.version },
                }}
                fields={inspectionFields(receipt)}
                confirm={{
                  title: '¿Registrar la inspección?',
                  description:
                    'Mueve el stock y avisa a la tienda; un error se corrige con un ajuste de inventario.',
                }}
                success="Inspección registrada"
              />
            )}
          </>
        }
      />
      {receipt.customerComment && (
        <p className="text-sm text-muted-foreground">Comentario del cliente: {receipt.customerComment}</p>
      )}
      <Section title="Ítems">
        <RecordTable
          rows={receipt.items}
          rowKey={(item) => item.id}
          columns={[
            { header: 'SKU', cell: (item) => <span className="font-mono text-xs">{item.sku}</span> },
            { header: 'Producto', cell: (item) => item.productName },
            { header: 'Unidades', align: 'right', cell: (item) => item.quantity },
            {
              header: 'Costo de salida',
              align: 'right',
              cell: (item) =>
                item.unitCostCents === null ? '—' : formatMoney(Math.round(item.unitCostCents)),
            },
            {
              header: 'Reembolso pedido',
              align: 'right',
              cell: (item) => formatMoney(item.requestedRefundCents),
            },
            {
              header: 'Inspección',
              cell: (item) =>
                item.condition === null ? (
                  'Pendiente'
                ) : (
                  <div className="grid gap-1">
                    <span className="flex flex-wrap gap-1">
                      <StatusBadge map={ITEM_CONDITION} value={item.condition} />
                      <StatusBadge
                        map={{ yes: ['Aceptado', 'success'], no: ['Rechazado', 'destructive'] }}
                        value={item.accepted ? 'yes' : 'no'}
                      />
                    </span>
                    {item.destination && (
                      <span className="text-xs">{labelOf(DESTINATION, item.destination)}</span>
                    )}
                    {item.notes && <span className="text-xs text-muted-foreground">{item.notes}</span>}
                  </div>
                ),
            },
          ]}
        />
      </Section>
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            ['Cliente', `${receipt.customer.name} · ${receipt.customer.email}`],
            ['Devolución en la tienda', `#${receipt.externalReturnNumber}`],
            ['Motivo', `${receipt.reason.name}${receipt.reason.isDefect ? ' (defecto)' : ''}`],
            ['Llegó', receipt.receivedAt ? formatDateTime(receipt.receivedAt) : '—'],
            ['Inspeccionada', receipt.inspectedAt ? formatDateTime(receipt.inspectedAt) : '—'],
            receipt.inspectedBy?.name ? ['Inspeccionó', receipt.inspectedBy.name] : null,
          ]}
        />
      </Section>
    </div>
  );
}

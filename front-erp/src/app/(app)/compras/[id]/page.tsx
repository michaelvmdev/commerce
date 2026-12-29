import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { APPROVAL_STATE } from '@/features/payables/payables';
import { sellableVariantOptions } from '@/features/products/variant-options';
import { activeSuppliers, activeWarehouseOptions, supplierOptions } from '@/features/purchasing/options';
import {
  CANCELLABLE_ORDER,
  ORDER_STATUS,
  type Order,
  RECEIVABLE_ORDER,
  TAX_CATEGORY,
  orderFields,
  receiptFields,
} from '@/features/purchasing/purchasing';
import { ReceiptsTable } from '@/features/purchasing/receipts-table';
import { formatDate, formatDateTime, formatMoney, trimDecimal } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Orden de compra' };

const REASON = [
  { name: 'reason', label: 'Motivo', kind: 'textarea', required: true, minLength: 3, maxLength: 500 },
] as const;

export default async function PurchaseOrderPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:purchasing.read');
  const { id } = await params;
  const order = await loadOrNotFound(() =>
    apiFetch<Order>('erp', `/purchasing/orders/${encodeURIComponent(id)}`),
  );
  if (order === null) notFound();
  const canWrite = hasPermission(user.permissions, 'erp:purchasing.write');
  const canReceive = canWrite && hasPermission(user.permissions, 'erp:inventory.move');
  const draft = order.status === 'draft';
  const [suppliers, warehouses, variants] = await Promise.all([
    canWrite && draft ? activeSuppliers() : [],
    canWrite && draft ? activeWarehouseOptions() : [],
    canWrite && draft ? sellableVariantOptions({ sellableOnly: false }) : [],
  ]);
  const path = `/purchasing/orders/${order.id}`;
  const version = { version: order.version };
  const currency = order.currency;

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/compras', label: 'Órdenes de compra' }}
        title={`Orden de compra ${order.number}`}
        badge={<StatusBadge map={ORDER_STATUS} value={order.status} />}
        description={`${order.supplier.legalName} · ${order.warehouse.code} · ${formatMoney(order.totalCents, currency)}`}
        actions={
          <>
            {canReceive && RECEIVABLE_ORDER.has(order.status) && (
              <ActionButton
                label="Registrar recepción"
                title={`Recepción de ${order.number}`}
                description={`Entra al stock de ${order.warehouse.code} al costo de la orden (SUNAT 02).`}
                request={{ api: 'erp', path: `${path}/receipts`, body: version }}
                fields={receiptFields(order)}
                confirm={{
                  title: '¿Registrar la recepción?',
                  description: 'Lo aceptado entra al kardex y no se edita.',
                }}
                redirect="/compras/recepciones/{receipt.id}"
                success="Recepción registrada"
              />
            )}
            {canWrite && draft && (
              <>
                <ActionButton
                  label="Enviar a aprobación"
                  request={{ api: 'erp', path: `${path}/submit`, body: version }}
                  confirm={{
                    title: '¿Enviar la orden a aprobación?',
                    description: 'Se aprueba por el total con IGV; mientras tanto no se edita.',
                  }}
                  success="Orden enviada a aprobación"
                />
                <ActionButton
                  label="Editar"
                  variant="outline"
                  title={`Editar ${order.number}`}
                  request={{ api: 'erp', method: 'PUT', path, body: version }}
                  fields={orderFields(supplierOptions(suppliers), warehouses, variants, order)}
                  success="Orden actualizada"
                />
              </>
            )}
            {canWrite && order.status === 'approved' && (
              <ActionButton
                label="Marcar como enviada"
                request={{ api: 'erp', path: `${path}/send`, body: version }}
                confirm={{ title: '¿La orden ya se envió al proveedor?', description: 'Queda como enviada.' }}
                success="Orden enviada"
              />
            )}
            {canWrite && order.status === 'partially_received' && (
              <ActionButton
                label="Cerrar con faltante"
                variant="outline"
                title="Cerrar con faltante"
                description="Lo que falta ya no se espera."
                request={{ api: 'erp', path: `${path}/close`, body: version }}
                fields={[...REASON]}
                success="Orden cerrada"
              />
            )}
            {canWrite && CANCELLABLE_ORDER.has(order.status) && order.status !== 'pending_approval' && (
              <ActionButton
                label="Anular"
                variant="destructive"
                title={`Anular ${order.number}`}
                request={{ api: 'erp', path: `${path}/cancel`, body: version }}
                fields={[...REASON]}
                confirm={{ title: '¿Anular la orden?', description: 'No se puede deshacer.' }}
                success="Orden anulada"
              />
            )}
          </>
        }
      />
      {order.statusReason && <p className="text-sm text-muted-foreground">{order.statusReason}</p>}
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            [
              'Proveedor',
              <Link key="s" href={`/compras/proveedores/${order.supplier.id}`} className="underline">
                {order.supplier.legalName}
              </Link>,
            ],
            ['Documento', order.supplier.documentNumber],
            ['Almacén', `${order.warehouse.code} · ${order.warehouse.name}`],
            ['Moneda', order.exchangeRate ? `${currency} (tipo de cambio ${order.exchangeRate})` : currency],
            ['Plazo de pago', order.paymentTermsDays ? `${order.paymentTermsDays} días` : 'Contado'],
            ['Entrega esperada', order.expectedAt ? formatDate(order.expectedAt) : '—'],
            ['Incoterm', order.incoterm ?? '—'],
            ['Dirección de entrega', order.deliveryAddress ?? '—'],
            ['Creada', `${formatDateTime(order.createdAt)} · ${order.createdBy.name ?? '—'}`],
            order.approval !== null && [
              'Aprobación',
              <Link key="a" href={`/aprobaciones/${order.approval.requestId}`} className="underline">
                {labelOf(APPROVAL_STATE, order.approval.status)}
              </Link>,
            ],
            order.approvedAt !== null && ['Aprobada', formatDateTime(order.approvedAt)],
            order.sentAt !== null && ['Enviada', formatDateTime(order.sentAt)],
            order.closedAt !== null && ['Cerrada', formatDateTime(order.closedAt)],
            order.cancelledAt !== null && ['Anulada', formatDateTime(order.cancelledAt)],
            order.notes !== null && ['Notas', order.notes],
          ]}
        />
      </Section>
      <Section title="Líneas">
        <RecordTable
          rows={order.lines}
          rowKey={(line) => line.id}
          columns={[
            { header: '#', cell: (line) => line.lineNumber },
            {
              header: 'Producto',
              cell: (line) => (
                <div className="grid">
                  <span>{line.description}</span>
                  <span className="font-mono text-xs text-muted-foreground">{line.sku}</span>
                </div>
              ),
            },
            {
              header: 'Cantidad',
              align: 'right',
              cell: (line) =>
                `${line.quantity}${line.purchaseUomCode ? ` ${line.purchaseUomCode}` : ''}${line.uomFactor > 1 ? ` × ${line.uomFactor}` : ''}`,
            },
            { header: 'Recibido', align: 'right', cell: (line) => line.quantityReceived },
            { header: 'Pendiente', align: 'right', cell: (line) => line.quantityPending || '—' },
            {
              header: 'Precio sin IGV',
              align: 'right',
              cell: (line) => `${currency} ${trimDecimal(line.unitPrice)}`,
            },
            {
              header: 'Descuento',
              align: 'right',
              cell: (line) => (line.discountPercent ? `${line.discountPercent} %` : '—'),
            },
            { header: 'IGV', cell: (line) => labelOf(TAX_CATEGORY, line.taxCategory) },
            { header: 'Valor', align: 'right', cell: (line) => formatMoney(line.lineTotalCents, currency) },
          ]}
        />
        <DetailList
          columns={4}
          items={[
            ['Valor de venta', formatMoney(order.subtotalCents, currency)],
            ['IGV', formatMoney(order.taxCents, currency)],
            ['Total', formatMoney(order.totalCents, currency)],
            currency !== 'PEN' && ['Total en soles', formatMoney(order.totalPenCents)],
          ]}
        />
      </Section>
      <Section title="Recepciones">
        <ReceiptsTable rows={order.receipts} showOrder={false} />
      </Section>
    </div>
  );
}

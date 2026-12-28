import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@commerce/ui/components/badge';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { BILLING_STATUS } from '@/features/billing/labels';
import { DELIVERY_FIELDS, dispatchFields } from '@/features/sales/forms';
import {
  CHANNEL,
  DISPATCHABLE,
  DOC_TYPE,
  IDENTITY_DOCUMENT,
  INVOICE_KIND,
  ON_THE_WAY,
  ORDER_STATUS,
  RESERVATION_STATUS,
  SHIPMENT_STATUS,
} from '@/features/sales/labels';
import type { Carrier, SalesOrderDetail } from '@/features/sales/types';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr, loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Pedido de venta' };

export default async function SalesOrderPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:sales.read');
  const { id } = await params;
  const order = await loadOrNotFound(() =>
    apiFetch<SalesOrderDetail>('erp', `/sales/orders/${encodeURIComponent(id)}`),
  );
  if (order === null) notFound();
  const canWrite = hasPermission(user.permissions, 'erp:sales.write');
  const canShip = hasPermission(user.permissions, 'erp:shipping.write');
  const carriers = canShip ? await loadOr(() => apiFetch<Carrier[]>('erp', '/sales/carriers'), []) : [];
  const path = `/sales/orders/${order.id}`;
  const version = { version: order.version };
  const pending = order.lines.filter(
    (line) => line.reservation === null && line.quantityShipped < line.quantity,
  );
  const allocated = order.lines.some(
    (line) => line.reservation?.status === 'allocated' && line.quantityShipped < line.quantity,
  );
  const open = DISPATCHABLE.has(order.status);
  const shipped = order.lines.some((line) => line.quantityShipped > 0);
  const address = order.shipTo;

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/ventas', label: 'Pedidos de venta' }}
        title={`Pedido ${order.number}`}
        badge={
          <>
            <StatusBadge map={ORDER_STATUS} value={order.status} />
            <StatusBadge map={CHANNEL} value={order.channel} />
          </>
        }
        description={`${order.customer.name} · ${formatDateTime(order.placedAt)}`}
        actions={
          <>
            {canWrite && open && pending.length > 0 && (
              <ActionButton
                label="Asignar almacén"
                variant="outline"
                request={{ api: 'erp', path: `${path}/allocate`, body: version }}
                success="Asignación hecha"
              />
            )}
            {canShip && open && allocated && (
              <ActionButton
                label="Despachar"
                title={`Despachar ${order.number}`}
                description="Saca del almacén lo asignado (salida por venta) y registra el despacho; la tienda avisa al cliente."
                request={{ api: 'erp', path: `${path}/shipments`, body: version }}
                fields={dispatchFields(carriers)}
                success="Despacho registrado"
              />
            )}
            {canWrite &&
              order.channel === 'b2b' &&
              !shipped &&
              !['cancelled', 'rejected'].includes(order.status) && (
                <ActionButton
                  label="Anular"
                  submitLabel="Anular el pedido"
                  variant="destructive"
                  title={`Anular ${order.number}`}
                  description="Solo mientras nada haya salido del almacén. Libera el stock reservado."
                  request={{ api: 'erp', path: `${path}/cancel`, body: version }}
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
                  confirm={{ title: '¿Anular el pedido?', description: 'No se puede deshacer.' }}
                  success="Pedido anulado"
                />
              )}
          </>
        }
      />
      {order.status === 'cancelled' && order.cancelReason && (
        <p className="text-sm text-muted-foreground">
          Anulado el {formatDateTime(order.cancelledAt)}: {order.cancelReason}
        </p>
      )}
      <Section title="Líneas">
        <RecordTable
          rows={order.lines}
          rowKey={(line) => line.id}
          columns={[
            { header: 'SKU', cell: (line) => <span className="font-mono text-xs">{line.sku}</span> },
            {
              header: 'Descripción',
              cell: (line) => (
                <span>
                  {line.description} {line.isGift && <Badge variant="outline">Regalo</Badge>}
                </span>
              ),
            },
            {
              header: 'Cantidad',
              align: 'right',
              cell: (line) => (
                <span className="tabular-nums">
                  {line.quantityShipped}/{line.quantity}
                </span>
              ),
            },
            {
              header: 'Almacén',
              cell: (line) =>
                line.reservation ? (
                  <div className="flex items-center gap-1">
                    <StatusBadge map={RESERVATION_STATUS} value={line.reservation.status} />
                    <span className="text-xs">{line.reservation.warehouseCode ?? ''}</span>
                  </div>
                ) : line.quantityShipped < line.quantity ? (
                  <StatusBadge map={{ none: ['Por asignar', 'warning'] }} value="none" />
                ) : (
                  '—'
                ),
            },
            {
              header: 'Precio',
              align: 'right',
              cell: (line) => formatMoney(line.unitPriceCents, order.currency),
            },
            {
              header: 'Descuento',
              align: 'right',
              cell: (line) =>
                line.discountCents > 0 ? formatMoney(-line.discountCents, order.currency) : '—',
            },
            { header: 'Total', align: 'right', cell: (line) => formatMoney(line.totalCents, order.currency) },
          ]}
          footer={
            <DetailList
              columns={4}
              items={[
                ['Subtotal', formatMoney(order.totals.itemsSubtotalCents, order.currency)],
                order.totals.discountCents > 0 && [
                  'Descuentos',
                  formatMoney(-order.totals.discountCents, order.currency),
                ],
                ['Envío', formatMoney(order.totals.shippingCents, order.currency)],
                ['Total (IGV incluido)', formatMoney(order.totals.totalCents, order.currency)],
                ['IGV', formatMoney(order.totals.taxCents, order.currency)],
              ]}
            />
          }
        />
      </Section>
      <Section title={`Despachos (${order.shipments.length})`}>
        <RecordTable
          rows={order.shipments}
          rowKey={(shipment) => shipment.id}
          empty="Todavía no sale nada."
          columns={[
            { header: 'Despacho', cell: (shipment) => shipment.number },
            {
              header: 'Estado',
              cell: (shipment) => <StatusBadge map={SHIPMENT_STATUS} value={shipment.status} />,
            },
            { header: 'Almacén', cell: (shipment) => shipment.warehouseCode },
            { header: 'Courier', cell: (shipment) => shipment.carrier?.name ?? 'Reparto propio' },
            {
              header: 'Guía',
              cell: (shipment) =>
                shipment.trackingUrl ? (
                  <a href={shipment.trackingUrl} target="_blank" rel="noreferrer" className="underline">
                    {shipment.trackingNumber ?? 'Seguimiento'}
                  </a>
                ) : (
                  (shipment.trackingNumber ?? '—')
                ),
            },
            {
              header: 'Ítems',
              cell: (shipment) => shipment.items.map((item) => `${item.quantity} × ${item.sku}`).join(', '),
            },
            {
              header: 'Fechas',
              cell: (shipment) => (
                <div className="grid text-xs">
                  <span>Salió: {formatDateTime(shipment.dispatchedAt)}</span>
                  {shipment.deliveredAt && (
                    <span>
                      Entregado: {formatDateTime(shipment.deliveredAt)}
                      {shipment.receivedBy ? ` (${shipment.receivedBy})` : ''}
                    </span>
                  )}
                </div>
              ),
            },
            {
              header: '',
              align: 'right',
              cell: (shipment) =>
                canShip &&
                ON_THE_WAY.has(shipment.status) && (
                  <ActionButton
                    label="Registrar entrega"
                    variant="outline"
                    request={{
                      api: 'erp',
                      path: `/sales/shipments/${shipment.id}/delivery`,
                      body: { version: shipment.version },
                    }}
                    fields={DELIVERY_FIELDS}
                    success="Entrega registrada"
                  />
                ),
            },
          ]}
        />
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Cliente y comprobante">
          <DetailList
            columns={2}
            items={[
              ['Cliente', order.customer.name],
              [
                'Documento',
                `${labelOf(IDENTITY_DOCUMENT, order.customer.documentType)} ${order.customer.documentNumber}`,
              ],
              ['Correo', order.customer.email],
              ['Teléfono', order.customer.phone],
              ['Comprobante', labelOf(INVOICE_KIND, order.invoiceKind)],
              ['Referencia externa', order.externalReference],
              ['Aprobado', formatDateTime(order.approvedAt)],
              ['Almacén', order.warehouse?.code],
            ]}
          />
          {order.invoices.length > 0 && (
            <ul className="grid gap-1 text-sm">
              {order.invoices.map((invoice) => (
                <li key={invoice.id} className="flex flex-wrap items-center gap-2">
                  {hasPermission(user.permissions, 'erp:billing.read') ? (
                    <Link href={`/facturacion/${invoice.id}`} className="underline">
                      {labelOf(DOC_TYPE, invoice.docType)} {invoice.number}
                    </Link>
                  ) : (
                    <span>
                      {labelOf(DOC_TYPE, invoice.docType)} {invoice.number}
                    </span>
                  )}
                  <span className="tabular-nums">{formatMoney(invoice.totalCents, order.currency)}</span>
                  <StatusBadge map={BILLING_STATUS} value={invoice.status} />
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Entrega y pago">
          <DetailList
            columns={2}
            items={[
              address && ['Destinatario', `${address.recipientName} · ${address.phone}`],
              address && [
                'Dirección',
                [
                  address.addressLine1,
                  address.addressLine2,
                  address.district,
                  address.province,
                  address.department,
                ]
                  .filter(Boolean)
                  .join(', '),
              ],
              address?.reference ? ['Referencia', address.reference] : null,
              order.shipping && ['Envío', order.shipping.methodName],
              order.shipping?.estimatedTo
                ? [
                    'Fecha estimada',
                    `${formatDate(order.shipping.estimatedFrom)} – ${formatDate(order.shipping.estimatedTo)}`,
                  ]
                : null,
              order.payment && [
                'Pago',
                [
                  order.payment.provider,
                  order.payment.method,
                  order.payment.cardBrand,
                  order.payment.cardLast4 && `•••• ${order.payment.cardLast4}`,
                ]
                  .filter(Boolean)
                  .join(' · '),
              ],
              order.payment && ['Cargo', order.payment.chargeId],
            ]}
          />
        </Section>
      </div>
    </div>
  );
}

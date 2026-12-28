import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@commerce/ui/components/badge';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DOC_TYPE, IDENTITY_DOCUMENT, INVOICE_KIND, SHIPMENT_STATUS } from '@/features/sales/labels';
import type { SalesOrderRow } from '@/features/sales/types';
import {
  ACTOR,
  FULFILLMENT_STATUS,
  ORDER_EVENT,
  PAYMENT_STATUS,
  REDEMPTION_STATUS,
  STORE_ORDER_STATUS,
  type StoreOrderDetail,
  type StoreOrderDocument,
  type StoreOrderShipment,
  erpOrderNumber,
} from '@/features/store/orders/orders';
import { type OrderPayments, openDisputeFields, refundFields } from '@/features/store/payments/payments';
import { PaymentsSection } from '@/features/store/payments/payments-section';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr, loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Pedido de la tienda' };

export default async function StoreOrderPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission(['ecommerce:orders.read', 'ecommerce:orders.manage']);
  const { id } = await params;
  const path = `/backoffice/orders/${encodeURIComponent(id)}`;
  const order = await loadOrNotFound(() => apiFetch<StoreOrderDetail>('store', path));
  if (order === null) notFound();
  const [documents, shipments, payments, erpOrder] = await Promise.all([
    loadOr(() => apiFetch<StoreOrderDocument[]>('store', `${path}/documents`), []),
    loadOr(() => apiFetch<StoreOrderShipment[]>('store', `${path}/shipments`), []),
    loadOr(() => apiFetch<OrderPayments>('store', `${path}/payments`).then((result) => result.payments), []),
    hasPermission(user.permissions, 'erp:sales.read')
      ? loadOr(
          () =>
            apiFetch<Page<SalesOrderRow>>(
              'erp',
              withQuery('/sales/orders', { q: erpOrderNumber(order.number), pageSize: 5 }),
            ).then((page) => page.items.find((row) => row.number === erpOrderNumber(order.number)) ?? null),
          null,
        )
      : null,
  ]);
  const canRefund = hasPermission(user.permissions, 'ecommerce:payments.refund');
  const canManage = hasPermission(user.permissions, 'ecommerce:orders.manage');
  const refundableCents = payments.reduce(
    (sum, payment) => sum + (payment.stray ? 0 : payment.refundableCents),
    0,
  );
  const charged = payments.find((payment) => !payment.stray && payment.paidAt !== null) ?? null;
  const openDispute = payments.some((payment) =>
    payment.disputes.some((dispute) => dispute.status === 'open' || dispute.status === 'evidence_submitted'),
  );
  const address = order.shippingAddress;
  const totals = order.totals;
  const currency = order.currency;

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/tienda/pedidos', label: 'Pedidos de la tienda' }}
        title={`Pedido #${order.number}`}
        badge={
          <>
            <StatusBadge map={STORE_ORDER_STATUS} value={order.status} />
            <StatusBadge map={PAYMENT_STATUS} value={order.paymentStatus} />
            <StatusBadge map={FULFILLMENT_STATUS} value={order.fulfillmentStatus} />
          </>
        }
        description={`${order.customerName} · ${order.email} · ${formatDateTime(order.placedAt)}`}
        actions={
          <>
            {erpOrder && (
              <Link href={`/ventas/${erpOrder.id}`} className="self-center text-sm underline">
                Pedido {erpOrder.number} en el ERP
              </Link>
            )}
            {canRefund && refundableCents > 0 && !openDispute && (
              <ActionButton
                label="Devolver dinero"
                variant="outline"
                title={`Devolver dinero del pedido #${order.number}`}
                description={`Se pide a Culqi; quedan ${formatMoney(refundableCents, currency)} por devolver. El ERP emite la nota de crédito.`}
                request={{ api: 'store', path: `${path}/refunds`, body: { version: order.version } }}
                fields={refundFields(
                  refundableCents,
                  order.fulfillmentStatus === 'unfulfilled' && order.status === 'confirmed',
                )}
                confirm={{
                  title: '¿Devolver el dinero?',
                  description:
                    'Culqi devuelve el monto a la tarjeta o Yape del cliente; no se puede deshacer.',
                }}
                success="Devolución pedida a Culqi"
              />
            )}
            {canRefund && charged !== null && !openDispute && (
              <ActionButton
                label="Registrar contracargo"
                variant="outline"
                title="Contracargo informado por Culqi"
                description="Mientras siga abierto no se puede devolver dinero de este pedido."
                request={{ api: 'store', path: `${path}/disputes`, body: { version: order.version } }}
                fields={openDisputeFields(charged.amountCents - charged.refundedCents)}
                success="Contracargo registrado"
              />
            )}
            {order.status === 'pending_payment' && canManage && (
              <ActionButton
                label="Cancelar"
                submitLabel="Cancelar el pedido"
                variant="destructive"
                title={`Cancelar el pedido #${order.number}`}
                description="Solo pedidos sin pagar: libera los cupones reservados y el stock."
                request={{ api: 'store', path: `${path}/cancel`, body: { version: order.version } }}
                fields={[
                  {
                    name: 'reason',
                    label: 'Motivo',
                    kind: 'textarea',
                    required: true,
                    minLength: 3,
                    maxLength: 500,
                  },
                ]}
                confirm={{
                  title: '¿Cancelar el pedido?',
                  description: 'El cliente recibe un correo; no se puede deshacer.',
                }}
                success="Pedido cancelado"
              />
            )}
          </>
        }
      />
      {order.cancelReason && (
        <p className="text-sm text-muted-foreground">
          Cancelado el {formatDateTime(order.cancelledAt)}: {order.cancelReason}
        </p>
      )}
      <Section title="Productos">
        <RecordTable
          rows={order.lines}
          rowKey={(line) => line.id}
          columns={[
            { header: 'SKU', cell: (line) => <span className="font-mono text-xs">{line.sku}</span> },
            {
              header: 'Producto',
              cell: (line) => (
                <div className="grid">
                  <span>
                    {line.productTitle} {line.isGift && <Badge variant="outline">Regalo</Badge>}
                  </span>
                  {line.variantTitle && (
                    <span className="text-xs text-muted-foreground">{line.variantTitle}</span>
                  )}
                </div>
              ),
            },
            { header: 'Cantidad', align: 'right', cell: (line) => line.quantity },
            { header: 'Precio', align: 'right', cell: (line) => formatMoney(line.unitPriceCents, currency) },
            {
              header: 'Descuento',
              align: 'right',
              cell: (line) => (line.discountCents > 0 ? formatMoney(-line.discountCents, currency) : '—'),
            },
            { header: 'Total', align: 'right', cell: (line) => formatMoney(line.totalCents, currency) },
          ]}
          footer={
            <DetailList
              columns={4}
              items={[
                ['Productos', formatMoney(totals.itemsSubtotalCents, currency)],
                totals.itemsDiscountCents > 0 && [
                  'Descuento en productos',
                  formatMoney(-totals.itemsDiscountCents, currency),
                ],
                totals.orderDiscountCents > 0 && [
                  'Descuento del pedido',
                  formatMoney(-totals.orderDiscountCents, currency),
                ],
                ['Envío', formatMoney(totals.shippingCents - totals.shippingDiscountCents, currency)],
                ['IGV incluido', formatMoney(totals.taxCents, currency)],
                ['Total', formatMoney(totals.totalCents, currency)],
              ]}
            />
          }
        />
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Cliente y comprobante">
          <DetailList
            columns={2}
            items={[
              ['Nombre', order.customerName],
              ['Correo', order.email],
              ['Teléfono', order.phone],
              ['Cuenta', order.customerId ? 'Con cuenta' : 'Invitado'],
              ['Comprobante', labelOf(INVOICE_KIND, order.invoice.kind)],
              [
                'A nombre de',
                `${order.invoice.name} · ${labelOf(IDENTITY_DOCUMENT, order.invoice.documentType)} ${order.invoice.documentNumber}`,
              ],
              order.invoice.fiscalAddress ? ['Domicilio fiscal', order.invoice.fiscalAddress] : null,
              order.customerNote ? ['Nota del cliente', order.customerNote] : null,
            ]}
          />
        </Section>
        <Section title="Envío">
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
              order.shipping && [
                'Método',
                `${order.shipping.methodName} · ${formatMoney(order.shipping.finalPriceCents, currency)}`,
              ],
              order.shipping?.estimatedTo
                ? [
                    'Llega',
                    `${formatDate(order.shipping.estimatedFrom)} – ${formatDate(order.shipping.estimatedTo)}`,
                  ]
                : null,
              ['Pagado', formatDateTime(order.paidAt)],
              order.status === 'pending_payment' ? ['Vence', formatDateTime(order.expiresAt)] : null,
              order.completedAt ? ['Completado', formatDateTime(order.completedAt)] : null,
            ]}
          />
        </Section>
      </div>
      <PaymentsSection payments={payments} currency={currency} canRefund={canRefund} canManage={canManage} />
      <Section title={`Envíos (${shipments.length})`}>
        <RecordTable
          rows={shipments}
          rowKey={(shipment) => shipment.id}
          empty="El ERP todavía no informa despachos."
          columns={[
            { header: 'Despacho', cell: (shipment) => shipment.number },
            {
              header: 'Estado',
              cell: (shipment) => <StatusBadge map={SHIPMENT_STATUS} value={shipment.status} />,
            },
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
              header: 'Fechas',
              cell: (shipment) => (
                <div className="grid text-xs">
                  <span>Salió: {formatDateTime(shipment.dispatchedAt)}</span>
                  {shipment.deliveredAt && <span>Entregado: {formatDateTime(shipment.deliveredAt)}</span>}
                </div>
              ),
            },
          ]}
        />
      </Section>
      <Section title={`Comprobantes (${documents.length})`}>
        <RecordTable
          rows={documents}
          rowKey={(document) => document.id}
          empty="El ERP todavía no emite el comprobante."
          columns={[
            {
              header: 'Comprobante',
              cell: (document) => `${labelOf(DOC_TYPE, document.docType)} ${document.fullNumber}`,
            },
            { header: 'Emitido', cell: (document) => formatDateTime(document.issuedAt) },
            {
              header: 'Total',
              align: 'right',
              cell: (document) => formatMoney(document.totalCents, currency),
            },
            {
              header: 'SUNAT',
              cell: (document) => (
                <Badge variant={document.sunatStatus === 'accepted' ? 'default' : 'outline'}>
                  {document.sunatStatus === 'accepted' ? 'Aceptado' : 'Observado'}
                </Badge>
              ),
            },
            {
              header: '',
              align: 'right',
              cell: (document) => (
                <span className="flex justify-end gap-2 text-sm">
                  {document.pdfUrl && (
                    <a href={document.pdfUrl} target="_blank" rel="noreferrer" className="underline">
                      PDF
                    </a>
                  )}
                  {document.xmlUrl && (
                    <a href={document.xmlUrl} target="_blank" rel="noreferrer" className="underline">
                      XML
                    </a>
                  )}
                </span>
              ),
            },
          ]}
        />
      </Section>
      {order.redemptions.length > 0 && (
        <Section title="Promociones y cupones">
          <RecordTable
            rows={order.redemptions}
            rowKey={(redemption) => `${redemption.promotionId}-${redemption.couponCode ?? ''}`}
            columns={[
              { header: 'Cupón', cell: (redemption) => redemption.couponCode ?? 'Automática' },
              {
                header: 'Descuento',
                align: 'right',
                cell: (redemption) => formatMoney(redemption.discountCents, currency),
              },
              {
                header: 'Canje',
                cell: (redemption) => <StatusBadge map={REDEMPTION_STATUS} value={redemption.status} />,
              },
            ]}
          />
        </Section>
      )}
      <Section title="Historial">
        <ol className="grid gap-2 text-sm">
          {[...order.events].reverse().map((event, index) => (
            <li key={`${event.occurredAt}-${index}`} className="grid gap-0.5 border-l-2 pl-3">
              <span className="text-xs text-muted-foreground">
                {formatDateTime(event.occurredAt)} · {labelOf(ACTOR, event.actorType)}
                {!event.visibleToCustomer && ' · interno'}
              </span>
              <span>
                <span className="font-medium">{ORDER_EVENT[event.type] ?? event.type}</span>
                {event.note && <span className="text-muted-foreground"> · {event.note}</span>}
                {event.toStatus && (
                  <>
                    {' '}
                    →{' '}
                    <StatusBadge
                      map={{ ...STORE_ORDER_STATUS, ...FULFILLMENT_STATUS }}
                      value={event.toStatus}
                    />
                  </>
                )}
              </span>
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

import { ExternalLink, FileText, Truck } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { OrderSummary } from '@/features/orders/components/order-summary';
import {
  FULFILLMENT_LABELS,
  loadOrder,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
} from '@/features/orders/orders';
import { CancelReturnButton } from '@/features/returns/components/cancel-return-button';
import { RETURN_STATUS_LABELS } from '@/features/returns/labels';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { safeHref } from '@/lib/markdown';
import { shopFetch } from '@/lib/server/shop';
import {
  type OrderDocumentDto,
  type OrderShipmentDto,
  type ReturnOptionsDto,
  type ReturnResponseDto,
} from '@/generated/store/model';

export const metadata: Metadata = { title: 'Detalle del pedido', robots: { index: false } };

const DOC_LABELS: Record<string, string> = {
  boleta: 'Boleta',
  factura: 'Factura',
  nota_credito: 'Nota de crédito',
  nota_debito: 'Nota de débito',
};

export default async function AccountOrderPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = await loadOrder(id);
  const paid = order.status === 'confirmed' || order.status === 'completed';
  const [documents, shipments, returns, returnOptions] = paid
    ? await Promise.all([
        shopFetch<OrderDocumentDto[]>(`/store/orders/${id}/documents`, { auth: 'required' }),
        shopFetch<OrderShipmentDto[]>(`/store/orders/${id}/shipments`, { auth: 'required' }),
        shopFetch<ReturnResponseDto[]>(`/store/orders/${id}/returns`, { auth: 'required' }),
        shopFetch<ReturnOptionsDto>(`/store/orders/${id}/returns/options`, { auth: 'required' }).catch(
          () => null,
        ),
      ])
    : [[], [], [], null];
  const canReturn = returnOptions?.lines.some((line) => line.returnableQuantity > 0) ?? false;

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Pedido N.º {order.number}</h1>
          <p className="text-sm text-muted-foreground">
            {formatDateTime(order.placedAt)} · {ORDER_STATUS_LABELS[order.status]}
            {order.status === 'confirmed' &&
              ` · ${FULFILLMENT_LABELS[order.fulfillmentStatus] ?? order.fulfillmentStatus}`}{' '}
            · Pago: {PAYMENT_STATUS_LABELS[order.paymentStatus] ?? order.paymentStatus}
          </p>
        </div>
        <div className="flex gap-2">
          {order.status === 'pending_payment' && (
            <Link
              href={`/pedido/${order.id}`}
              className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
            >
              Pagar
            </Link>
          )}
          {canReturn && (
            <Link
              href={`/cuenta/pedidos/${order.id}/devolucion`}
              className="rounded-md border px-3 py-2 text-sm font-medium"
            >
              Devolver productos
            </Link>
          )}
          <Link
            href={`/cuenta/consultas/nueva?pedido=${order.id}`}
            className="rounded-md border px-3 py-2 text-sm"
          >
            Ayuda con este pedido
          </Link>
        </div>
      </header>

      {shipments.length > 0 && (
        <section aria-labelledby="envios" className="space-y-2">
          <h2 id="envios" className="flex items-center gap-2 font-semibold">
            <Truck className="size-4" aria-hidden /> Envíos
          </h2>
          <ul className="space-y-2">
            {shipments.map((shipment) => {
              const tracking = shipment.trackingUrl ? safeHref(shipment.trackingUrl) : null;
              return (
                <li key={shipment.id} className="rounded-md border p-3 text-sm">
                  <p className="font-medium">
                    {shipment.status === 'delivered'
                      ? `Entregado el ${formatDate(shipment.deliveredAt)}`
                      : `En camino desde el ${formatDate(shipment.dispatchedAt)}`}
                  </p>
                  <p className="text-muted-foreground">
                    {shipment.carrier?.name ?? 'Courier'}
                    {shipment.trackingNumber && ` · Guía ${shipment.trackingNumber}`}
                    {shipment.status !== 'delivered' &&
                      shipment.estimatedTo &&
                      ` · Llega a más tardar el ${formatDate(shipment.estimatedTo)}`}
                  </p>
                  {tracking && (
                    <a
                      href={tracking}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 underline"
                    >
                      Seguir el envío <ExternalLink className="size-3" aria-hidden />
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {documents.length > 0 && (
        <section aria-labelledby="comprobantes" className="space-y-2">
          <h2 id="comprobantes" className="flex items-center gap-2 font-semibold">
            <FileText className="size-4" aria-hidden /> Comprobantes
          </h2>
          <ul className="divide-y rounded-md border text-sm">
            {documents.map((document) => {
              const pdf = document.pdfUrl ? safeHref(document.pdfUrl) : null;
              return (
                <li key={document.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <span>
                    {DOC_LABELS[document.docType] ?? document.docType} {document.fullNumber} ·{' '}
                    {formatDate(document.issuedAt)} · {formatMoney(document.totalCents)}
                  </span>
                  {pdf && (
                    <a href={pdf} target="_blank" rel="noopener noreferrer" className="underline">
                      Ver PDF
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {returns.length > 0 && (
        <section aria-labelledby="devoluciones" className="space-y-2">
          <h2 id="devoluciones" className="font-semibold">
            Devoluciones
          </h2>
          <ul className="space-y-2">
            {returns.map((item) => (
              <li key={item.id} className="space-y-1 rounded-md border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">
                    Devolución N.º {item.number} · {RETURN_STATUS_LABELS[item.status] ?? item.status}
                  </p>
                  {item.status === 'requested' || item.status === 'approved' ? (
                    <CancelReturnButton orderId={order.id} returnId={item.id} version={item.version} />
                  ) : null}
                </div>
                <p className="text-muted-foreground">
                  {item.reason.name} ·{' '}
                  {item.items.map((line) => `${line.quantity} × ${line.productTitle}`).join(', ')}
                </p>
                <p>
                  Reembolso{' '}
                  {item.approvedRefundCents === null
                    ? `estimado ${formatMoney(item.estimatedRefundCents)}`
                    : formatMoney(item.approvedRefundCents)}
                </p>
                {item.rejectionReason && <p className="text-destructive">{item.rejectionReason}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <OrderSummary order={order} />

      {order.timeline.length > 0 && (
        <section aria-labelledby="historial" className="space-y-2">
          <h2 id="historial" className="font-semibold">
            Historial
          </h2>
          <ol className="space-y-1 border-l pl-4 text-sm">
            {order.timeline.map((entry, index) => (
              <li key={`${entry.occurredAt}-${index}`}>
                <span className="text-muted-foreground">{formatDateTime(entry.occurredAt)}</span> ·{' '}
                {entry.note ??
                  (entry.toStatus
                    ? (ORDER_STATUS_LABELS[entry.toStatus] ??
                      FULFILLMENT_LABELS[entry.toStatus] ??
                      entry.toStatus)
                    : entry.type)}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

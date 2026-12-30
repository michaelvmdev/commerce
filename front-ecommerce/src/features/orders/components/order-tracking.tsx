import { ExternalLink, FileText, Truck } from 'lucide-react';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { safeHref } from '@/lib/markdown';
import { type OrderDocumentDto, type OrderResponseDto, type OrderShipmentDto } from '@/generated/store/model';
import { FULFILLMENT_LABELS, ORDER_STATUS_LABELS } from '../orders';

const DOC_LABELS: Record<string, string> = {
  boleta: 'Boleta',
  factura: 'Factura',
  nota_credito: 'Nota de crédito',
  nota_debito: 'Nota de débito',
};

/** Despachos del pedido con courier, guía y enlace de seguimiento (de `ShipmentDispatched`). */
export function OrderShipments({ shipments }: { readonly shipments: readonly OrderShipmentDto[] }) {
  if (shipments.length === 0) return null;
  return (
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
  );
}

/** Boletas, facturas y notas de crédito del pedido. */
export function OrderDocuments({ documents }: { readonly documents: readonly OrderDocumentDto[] }) {
  if (documents.length === 0) return null;
  return (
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
  );
}

/** Historial visible al cliente (estados del pedido y de la preparación). */
export function OrderTimeline({ order }: { readonly order: OrderResponseDto }) {
  if (order.timeline.length === 0) return null;
  return (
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
  );
}

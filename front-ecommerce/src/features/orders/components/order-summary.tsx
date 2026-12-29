import Image from 'next/image';
import { formatDate, formatMoney } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { DOCUMENT_LABELS, type DocumentType } from '@/lib/peru';
import { type OrderResponseDto } from '@/generated/store/model';

const title = (name: string) =>
  name.toLocaleLowerCase('es-PE').replace(/(^|\s)\p{L}/gu, (letter) => letter.toLocaleUpperCase('es-PE'));

/** Líneas, totales, entrega y comprobante de un pedido (snapshot del checkout). */
export function OrderSummary({ order }: { readonly order: OrderResponseDto }) {
  const totals = order.totals;
  const address = order.shippingAddress;
  const discount = totals.itemsDiscountCents + totals.orderDiscountCents;
  return (
    <div className="space-y-6">
      <ul className="divide-y rounded-lg border">
        {order.lines.map((line) => {
          const src = mediaUrl(line.imageUrl);
          return (
            <li key={line.id} className="flex gap-3 p-3 text-sm">
              <span className="relative block size-14 shrink-0 overflow-hidden rounded-md bg-muted">
                {src !== null && <Image src={src} alt="" fill sizes="56px" className="object-cover" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{line.productTitle}</p>
                {line.options.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {line.options.map((option) => `${option.name}: ${option.value}`).join(' · ')}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {line.quantity} × {formatMoney(line.unitPriceCents)}
                  {line.isGift && ' · Regalo'}
                </p>
              </div>
              <div className="text-right">
                <p className="font-medium">{formatMoney(line.totalCents)}</p>
                {line.discountCents > 0 && (
                  <s className="text-xs text-muted-foreground">{formatMoney(line.lineSubtotalCents)}</s>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <dl className="space-y-1 text-sm">
        <div className="flex justify-between">
          <dt>Productos</dt>
          <dd>{formatMoney(totals.itemsSubtotalCents)}</dd>
        </div>
        {discount > 0 && (
          <div className="flex justify-between text-emerald-700">
            <dt>Descuentos</dt>
            <dd>-{formatMoney(discount)}</dd>
          </div>
        )}
        <div className="flex justify-between">
          <dt>Envío ({order.shipping.methodName})</dt>
          <dd>
            {order.shipping.finalPriceCents === 0 ? 'Gratis' : formatMoney(order.shipping.finalPriceCents)}
          </dd>
        </div>
        <div className="flex justify-between border-t pt-2 text-base font-semibold">
          <dt>Total</dt>
          <dd>{formatMoney(totals.totalCents)}</dd>
        </div>
        <p className="text-xs text-muted-foreground">Incluye IGV de {formatMoney(totals.taxCents)}.</p>
      </dl>
      <div className="grid gap-4 text-sm sm:grid-cols-2">
        <section>
          <h3 className="mb-1 font-semibold">Entrega</h3>
          <p>{address.recipientName}</p>
          <p>
            {address.addressLine1}
            {address.addressLine2 ? `, ${address.addressLine2}` : ''}
          </p>
          <p>
            {title(address.district)}, {title(address.province)}, {title(address.department)}
          </p>
          {address.reference && <p className="text-muted-foreground">Ref.: {address.reference}</p>}
          <p className="text-muted-foreground">{address.phone}</p>
          {order.shipping.estimatedFrom && order.shipping.estimatedTo && (
            <p className="mt-1 text-muted-foreground">
              Llegada estimada: {formatDate(order.shipping.estimatedFrom)} –{' '}
              {formatDate(order.shipping.estimatedTo)}
            </p>
          )}
        </section>
        <section>
          <h3 className="mb-1 font-semibold">Comprobante</h3>
          <p>{order.invoice.kind === 'factura' ? 'Factura' : 'Boleta'}</p>
          <p>
            {DOCUMENT_LABELS[order.invoice.documentType as DocumentType] ?? order.invoice.documentType}{' '}
            {order.invoice.documentNumber}
          </p>
          <p>{order.invoice.name}</p>
          {order.invoice.fiscalAddress && (
            <p className="text-muted-foreground">{order.invoice.fiscalAddress}</p>
          )}
        </section>
      </div>
    </div>
  );
}

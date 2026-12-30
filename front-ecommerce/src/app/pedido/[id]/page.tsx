import { CheckCircle2, Clock, XCircle } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { storeName, storeSettings } from '@/features/content/content';
import { CancelOrderButton } from '@/features/orders/components/cancel-order-button';
import { OrderSummary } from '@/features/orders/components/order-summary';
import { OrderDocuments, OrderShipments, OrderTimeline } from '@/features/orders/components/order-tracking';
import {
  FULFILLMENT_LABELS,
  loadOrder,
  loadOrderTracking,
  ORDER_STATUS_LABELS,
} from '@/features/orders/orders';
import { PayPanel } from '@/features/payments/components/pay-panel';
import { paymentSetup } from '@/features/payments/payments';
import { formatDateTime, formatMoney } from '@/lib/format';
import { currentCustomer } from '@/lib/server/shop';

export const metadata: Metadata = { title: 'Tu pedido', robots: { index: false } };

export default async function OrderPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = await loadOrder(id);
  const [setup, settings, customer, tracking] = await Promise.all([
    paymentSetup(),
    storeSettings(),
    currentCustomer(),
    loadOrderTracking(order),
  ]);
  const pending = order.status === 'pending_payment';
  const expired = pending && order.expiresAt !== null && new Date(order.expiresAt).getTime() <= Date.now();

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header className="space-y-2">
        <p className="text-sm text-muted-foreground">Pedido N.º {order.number}</p>
        {order.status === 'cancelled' ? (
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <XCircle className="size-6 text-destructive" aria-hidden /> Pedido cancelado
          </h1>
        ) : pending ? (
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <Clock className="size-6 text-amber-600" aria-hidden /> Falta el pago
          </h1>
        ) : (
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <CheckCircle2 className="size-6 text-emerald-600" aria-hidden /> ¡Gracias por tu compra!
          </h1>
        )}
        {!pending && order.status !== 'cancelled' && (
          <p className="text-sm">
            Te enviamos la confirmación a <strong>{order.email}</strong>. Estado:{' '}
            {ORDER_STATUS_LABELS[order.status]} ·{' '}
            {FULFILLMENT_LABELS[order.fulfillmentStatus] ?? order.fulfillmentStatus}.
          </p>
        )}
        {order.status === 'cancelled' && order.cancelReason && (
          <p className="text-sm text-muted-foreground">Motivo: {order.cancelReason}</p>
        )}
      </header>

      <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-8">
          <OrderShipments shipments={tracking.shipments} />
          <OrderDocuments documents={tracking.documents} />
          <OrderSummary order={order} />
          <OrderTimeline order={order} />
        </div>
        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          {pending && (
            <section className="space-y-3 rounded-lg border p-4" aria-labelledby="pago">
              <h2 id="pago" className="font-semibold">
                Pago
              </h2>
              <p className="text-2xl font-semibold">{formatMoney(order.totals.totalCents)}</p>
              {order.expiresAt && (
                <p className="text-xs text-muted-foreground">
                  {expired
                    ? 'El plazo para pagar venció.'
                    : `Paga antes del ${formatDateTime(order.expiresAt)}; después el pedido se cancela solo.`}
                </p>
              )}
              {expired ? (
                <Link href="/carrito" className="block text-sm underline">
                  Volver al carrito
                </Link>
              ) : setup.enabled && setup.publicKey !== null ? (
                <PayPanel
                  orderId={order.id}
                  orderNumber={order.number}
                  amountCents={order.totals.totalCents}
                  email={order.email}
                  customerName={order.customerName}
                  storeName={storeName(settings)}
                  publicKey={setup.publicKey}
                  checkoutScript={setup.checkoutScript}
                  threeDsScript={setup.threeDsScript}
                />
              ) : (
                <p className="rounded bg-muted p-2 text-sm">
                  Los pagos en línea no están disponibles en este momento. Intenta más tarde.
                </p>
              )}
              {!expired && <CancelOrderButton orderId={order.id} />}
            </section>
          )}
          {!pending && (
            <section className="space-y-2 rounded-lg border p-4 text-sm">
              <p>Realizado el {formatDateTime(order.placedAt)}</p>
              {order.paidAt && <p>Pagado el {formatDateTime(order.paidAt)}</p>}
              {customer !== null ? (
                <Link href={`/cuenta/pedidos/${order.id}`} className="block underline">
                  Ver el seguimiento en tu cuenta
                </Link>
              ) : (
                <p className="text-muted-foreground">
                  Guarda el número de pedido: con él y tu correo lo sigues desde{' '}
                  <Link href="/seguimiento" className="underline">
                    Seguimiento de pedido
                  </Link>
                  , también en otro dispositivo. ¿Prefieres una cuenta?{' '}
                  <Link href="/registro" className="underline">
                    Créala con el mismo correo
                  </Link>{' '}
                  y tus pedidos se vincularán al verificarlo.
                </p>
              )}
              <Link href="/productos" className="block underline">
                Seguir comprando
              </Link>
            </section>
          )}
          <Link href={`/ayuda?pedido=${order.id}`} className="block text-sm underline">
            ¿Necesitas ayuda con este pedido?
          </Link>
        </aside>
      </div>
    </div>
  );
}

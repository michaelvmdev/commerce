import type { Metadata } from 'next';
import Link from 'next/link';
import { OrderLookupFormView } from '@/features/orders/components/order-lookup-form';
import { param } from '@/lib/search-params';

export const metadata: Metadata = {
  title: 'Seguimiento de pedido',
  description: 'Revisa el estado, el envío y el comprobante de un pedido hecho sin cuenta.',
  alternates: { canonical: '/seguimiento' },
};

export default async function OrderTrackingPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const number = param(await searchParams, 'pedido') ?? '';
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold">Seguimiento de pedido</h1>
      <p className="text-sm text-muted-foreground">
        ¿Compraste sin cuenta? Escribe el número de pedido que te enviamos por correo y el correo con que lo
        hiciste. Verás su estado, el envío con la guía del courier y tu comprobante.
      </p>
      <OrderLookupFormView defaultNumber={/^\d{1,12}$/.test(number) ? number : ''} />
      <div className="space-y-1 text-sm">
        <p>
          ¿Tienes cuenta?{' '}
          <Link href="/ingresar?next=%2Fcuenta%2Fpedidos" className="underline">
            Inicia sesión
          </Link>{' '}
          para ver todos tus pedidos.
        </p>
        <p>
          ¿Algo salió mal con tu pedido?{' '}
          <Link href="/ayuda" className="underline">
            Escríbenos
          </Link>
          .
        </p>
      </div>
    </div>
  );
}

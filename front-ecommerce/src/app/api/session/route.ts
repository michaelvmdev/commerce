import { shopCall } from '@/lib/server/shop';

/**
 * Lo que el encabezado muestra del visitante (cliente y unidades del carrito). Se pide desde el
 * navegador para que las páginas del catálogo no lean cookies y sigan con caché (ISR).
 */
export const dynamic = 'force-dynamic';

export interface SessionSummary {
  readonly signedIn: boolean;
  readonly firstName: string | null;
  readonly cartCount: number;
}

export async function GET(): Promise<Response> {
  const [me, cart] = await Promise.all([
    shopCall<{ firstName: string }>('/customers/me'),
    shopCall<{ totals: { itemCount: number } }>('/store/cart'),
  ]);
  const summary: SessionSummary = {
    signedIn: me.ok,
    firstName: me.ok ? me.value.firstName : null,
    cartCount: cart.ok ? cart.value.totals.itemCount : 0,
  };
  return Response.json(summary, { headers: { 'cache-control': 'private, no-store' } });
}

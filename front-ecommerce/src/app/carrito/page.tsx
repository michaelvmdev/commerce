import type { Metadata } from 'next';
import { loadCart } from '@/features/cart/cart';
import { CartView } from '@/features/cart/components/cart-view';

export const metadata: Metadata = { title: 'Carrito', robots: { index: false } };

export default async function CartPage() {
  const cart = await loadCart();
  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold">Carrito</h1>
      <CartView initial={cart} />
    </>
  );
}

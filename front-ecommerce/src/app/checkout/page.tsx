import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { randomUUID } from 'node:crypto';
import { loadCart } from '@/features/cart/cart';
import { checkoutBlocker } from '@/features/cart/presentation';
import { CheckoutFormView } from '@/features/checkout/components/checkout-form';
import { currentCustomer, shopFetch } from '@/lib/server/shop';
import { type AddressResponseDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Finalizar compra', robots: { index: false } };

export default async function CheckoutPage() {
  const [cart, customer] = await Promise.all([loadCart(), currentCustomer()]);
  if (checkoutBlocker(cart) !== null) redirect('/carrito');
  const addresses =
    customer === null
      ? []
      : await shopFetch<AddressResponseDto[]>('/customers/me/addresses', { auth: 'required' });
  return (
    <>
      <h1 className="mb-6 text-2xl font-semibold">Finalizar compra</h1>
      <CheckoutFormView cart={cart} customer={customer} addresses={addresses} idempotencyKey={randomUUID()} />
    </>
  );
}

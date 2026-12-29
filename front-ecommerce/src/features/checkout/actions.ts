'use server';

import { cookies } from 'next/headers';
import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { secureCookies } from '@/lib/server/env';
import { forgetCartToken, readSession, rememberGuestOrder } from '@/lib/server/session';
import { shopCall } from '@/lib/server/shop';
import { type CartResponseDto, type OrderResponseDto } from '@/generated/store/model';
import { type CheckoutForm, checkoutRequest, checkoutSchema } from './schema';

/**
 * Crea el pedido `pending_payment` con el carrito actual. La `Idempotency-Key` la genera la página
 * (una por carga): un doble clic o un reintento tras un corte no crean dos pedidos.
 */
export async function placeOrder(
  form: CheckoutForm,
  expectedTotalCents: number,
  idempotencyKey: string,
): Promise<ActionResult<{ orderId: string }>> {
  if (
    !z.uuid().safeParse(idempotencyKey).success ||
    !z.int().nonnegative().safeParse(expectedTotalCents).success
  ) {
    return invalid('Recarga la página e intenta de nuevo.');
  }
  const jar = await cookies();
  const stored = readSession(jar);
  const guest = stored.accessToken === null;
  const parsed = checkoutSchema.safeParse({ ...form, guest });
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa los datos del formulario.');

  const cart = await shopCall<CartResponseDto>('/store/cart');
  if (!cart.ok) return failure(cart.problem);
  const ubigeoCode = cart.value.shipping?.ubigeo.code;
  if (ubigeoCode === undefined) return invalid('Elige el distrito de entrega en el carrito.');

  const result = await shopCall<OrderResponseDto>('/store/checkout', {
    method: 'POST',
    body: checkoutRequest(parsed.data, ubigeoCode, expectedTotalCents),
    idempotencyKey,
  });
  if (!result.ok) return failure(result.problem);

  if (guest && stored.cartToken !== null) {
    // El invitado ve y paga su pedido con el token del carrito que lo originó.
    rememberGuestOrder(jar, { orderId: result.value.id, cartToken: stored.cartToken }, secureCookies());
    forgetCartToken(jar);
  }
  return ok({ orderId: result.value.id });
}

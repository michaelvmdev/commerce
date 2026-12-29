'use server';

import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { keepCartToken } from '@/lib/server/cart-cookie';
import { shopCall } from '@/lib/server/shop';
import { type CartMutationResponseDto } from '@/generated/store/model';

const input = z.object({ variantId: z.uuid(), quantity: z.int().min(1).max(99) });

/** Agrega una variante al carrito (crea el de invitado si no hay). Devuelve las unidades totales. */
export async function addToCart(
  variantId: string,
  quantity: number,
): Promise<ActionResult<{ itemCount: number }>> {
  const parsed = input.safeParse({ variantId, quantity });
  if (!parsed.success) return invalid('Elige una cantidad entre 1 y 99.');
  const result = await shopCall<CartMutationResponseDto>('/store/cart/items', {
    method: 'POST',
    body: parsed.data,
  });
  if (!result.ok) return failure(result.problem);
  await keepCartToken(result.value.cartToken);
  return ok({ itemCount: result.value.cart.totals.itemCount });
}

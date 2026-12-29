'use server';

import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { keepCartToken } from '@/lib/server/cart-cookie';
import { shopCall } from '@/lib/server/shop';
import { type CartMutationResponseDto, type CartResponseDto } from '@/generated/store/model';

/**
 * Cambios del carrito desde `/carrito`. Cada uno devuelve el carrito recalculado (precios,
 * promociones, envío) para pintarlo sin recargar.
 */
type CartResult = ActionResult<CartResponseDto>;

const id = z.uuid();

async function mutate(path: string, init: { method: string; body?: unknown }): Promise<CartResult> {
  const result = await shopCall<CartMutationResponseDto>(`/store/cart${path}`, init);
  if (!result.ok) return failure(result.problem);
  await keepCartToken(result.value.cartToken);
  return ok(result.value.cart);
}

export async function updateLineQuantity(lineId: string, quantity: number): Promise<CartResult> {
  if (!id.safeParse(lineId).success || !z.int().min(0).max(999).safeParse(quantity).success) {
    return invalid('Cantidad no válida.');
  }
  return mutate(`/lines/${lineId}`, { method: 'PATCH', body: { quantity } });
}

export async function removeLine(lineId: string): Promise<CartResult> {
  if (!id.safeParse(lineId).success) return invalid('Producto no válido.');
  return mutate(`/lines/${lineId}`, { method: 'DELETE' });
}

export async function saveForLater(lineId: string): Promise<CartResult> {
  if (!id.safeParse(lineId).success) return invalid('Producto no válido.');
  return mutate(`/lines/${lineId}/save-for-later`, { method: 'POST' });
}

export async function moveToCart(lineId: string): Promise<CartResult> {
  if (!id.safeParse(lineId).success) return invalid('Producto no válido.');
  return mutate(`/lines/${lineId}/move-to-cart`, { method: 'POST' });
}

export async function applyCoupon(code: string): Promise<CartResult> {
  const trimmed = code.trim();
  if (trimmed.length < 2 || trimmed.length > 64) return invalid('Escribe el código del cupón.');
  return mutate('/coupons', { method: 'POST', body: { code: trimmed } });
}

export async function removeCoupon(code: string): Promise<CartResult> {
  if (code.length < 1 || code.length > 64) return invalid('Cupón no válido.');
  return mutate(`/coupons/${encodeURIComponent(code)}`, { method: 'DELETE' });
}

export async function chooseShipping(ubigeoCode: string, methodCode?: string): Promise<CartResult> {
  if (!/^\d{6}$/.test(ubigeoCode)) return invalid('Elige el distrito.');
  if (methodCode !== undefined && !/^[A-Za-z0-9_-]{1,40}$/.test(methodCode))
    return invalid('Método no válido.');
  return mutate('/shipping', {
    method: 'PUT',
    body: { ubigeoCode, ...(methodCode === undefined ? {} : { methodCode }) },
  });
}

export async function clearShipping(): Promise<CartResult> {
  return mutate('/shipping', { method: 'DELETE' });
}

'use server';

import { z } from 'zod';
import { type SavedWishlistVariantsDto, type WishlistChangeResponseDto } from '@/generated/store/model';
import { type ActionResult, failure, invalid, loginRequired, ok } from '@/lib/action-result';
import { signedIn } from '@/lib/server/cart-cookie';
import { shopCall } from '@/lib/server/shop';
import { wishlistNameSchema } from './schema';

const ID = z.uuid();
const BASE = '/customers/me/wishlists';

/** En qué listas están estas variantes; null sin sesión (el corazón lleva al login). */
export async function wishlistState(
  variantIds: string[],
): Promise<ActionResult<SavedWishlistVariantsDto | null>> {
  const ids = variantIds.filter((id) => ID.safeParse(id).success).slice(0, 100);
  if (!(await signedIn()) || ids.length === 0) return ok(null);
  const result = await shopCall<SavedWishlistVariantsDto>(`${BASE}/saved?variantIds=${ids.join(',')}`);
  if (!result.ok) return result.problem.status === 401 ? ok(null) : failure(result.problem);
  return ok(result.value);
}

/** Guarda la variante en la lista elegida o en la predeterminada («Mi lista», se crea si no hay). */
export async function addToWishlist(
  variantId: string,
  wishlistId: string | null = null,
): Promise<ActionResult<WishlistChangeResponseDto>> {
  if (!ID.safeParse(variantId).success || (wishlistId !== null && !ID.safeParse(wishlistId).success))
    return invalid('Producto no válido.');
  if (!(await signedIn())) return loginRequired('Inicia sesión para guardar productos en tu lista.');
  const result = await shopCall<WishlistChangeResponseDto>(`${BASE}/items`, {
    method: 'POST',
    body: { variantId, ...(wishlistId === null ? {} : { wishlistId }) },
  });
  return result.ok ? ok(result.value) : failure(result.problem);
}

export async function removeFromWishlist(wishlistId: string, variantId: string): Promise<ActionResult> {
  if (!ID.safeParse(wishlistId).success || !ID.safeParse(variantId).success)
    return invalid('Producto no válido.');
  const result = await shopCall(`${BASE}/${wishlistId}/items/${variantId}`, {
    method: 'DELETE',
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function moveWishlistItem(
  wishlistId: string,
  variantId: string,
  targetWishlistId: string,
): Promise<ActionResult> {
  if (![wishlistId, variantId, targetWishlistId].every((id) => ID.safeParse(id).success))
    return invalid('Elige una lista.');
  const result = await shopCall(`${BASE}/${wishlistId}/items/${variantId}/move`, {
    method: 'POST',
    auth: 'required',
    body: { targetWishlistId },
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function createWishlist(name: string): Promise<ActionResult<{ wishlistId: string }>> {
  const parsed = wishlistNameSchema.safeParse(name);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa el nombre.');
  const result = await shopCall<WishlistChangeResponseDto>(BASE, {
    method: 'POST',
    auth: 'required',
    body: { name: parsed.data },
  });
  return result.ok ? ok({ wishlistId: result.value.wishlistId }) : failure(result.problem);
}

export async function renameWishlist(wishlistId: string, name: string): Promise<ActionResult> {
  const parsed = wishlistNameSchema.safeParse(name);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa el nombre.');
  if (!ID.safeParse(wishlistId).success) return invalid('Lista no válida.');
  const result = await shopCall(`${BASE}/${wishlistId}`, {
    method: 'PATCH',
    auth: 'required',
    body: { name: parsed.data },
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function deleteWishlist(wishlistId: string): Promise<ActionResult> {
  if (!ID.safeParse(wishlistId).success) return invalid('Lista no válida.');
  const result = await shopCall(`${BASE}/${wishlistId}`, { method: 'DELETE', auth: 'required' });
  return result.ok ? ok(null) : failure(result.problem);
}

/** Activa el enlace para compartir (si ya lo tenía, el mismo). */
export async function shareWishlist(wishlistId: string): Promise<ActionResult<{ shareToken: string }>> {
  if (!ID.safeParse(wishlistId).success) return invalid('Lista no válida.');
  const result = await shopCall<WishlistChangeResponseDto>(`${BASE}/${wishlistId}/share`, {
    method: 'POST',
    auth: 'required',
  });
  if (!result.ok) return failure(result.problem);
  return result.value.shareToken === null
    ? invalid('No se pudo crear el enlace.')
    : ok({ shareToken: result.value.shareToken });
}

export async function unshareWishlist(wishlistId: string): Promise<ActionResult> {
  if (!ID.safeParse(wishlistId).success) return invalid('Lista no válida.');
  const result = await shopCall(`${BASE}/${wishlistId}/share`, { method: 'DELETE', auth: 'required' });
  return result.ok ? ok(null) : failure(result.problem);
}

import { z } from 'zod';
import { formatMoney } from '@/lib/format';
import { type SavedWishlistVariantsDto, type WishlistItemDto } from '@/generated/store/model';

/** Enlace de una lista compartida (24 bytes en base64url). */
export const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,40}$/;

export const wishlistNameSchema = z
  .string()
  .trim()
  .min(1, 'Escribe un nombre para la lista.')
  .max(80, 'El nombre puede tener hasta 80 caracteres.');

/** Ruta pública de una lista compartida. */
export function sharedPath(shareToken: string): string {
  return `/listas/${shareToken}`;
}

/** La primera lista que tiene la variante (para quitarla con el corazón), o null. */
export function savedIn(state: SavedWishlistVariantsDto | null, variantId: string): string | null {
  return state?.saved.find((entry) => entry.variantId === variantId)?.wishlistId ?? null;
}

/** «Bajó S/ 10.00 desde que lo guardaste» o null. */
export function priceDropLabel(item: Pick<WishlistItemDto, 'priceDropCents'>): string | null {
  return item.priceDropCents === null || item.priceDropCents <= 0
    ? null
    : `Bajó ${formatMoney(item.priceDropCents)} desde que lo guardaste`;
}

/** Enlace a la ficha con la variante elegida (solo si la ficha sigue publicada). */
export function itemHref(item: WishlistItemDto): string | null {
  return item.product.published ? `/productos/${item.product.slug}?variante=${item.variantId}` : null;
}

/** «Rojo / M» o las opciones de la variante. */
export function variantLabel(item: WishlistItemDto): string | null {
  if (item.product.variantTitle !== null && item.product.variantTitle.trim() !== '')
    return item.product.variantTitle;
  const options = item.product.options.map((option) => option.value).join(' / ');
  return options === '' ? null : options;
}

export function itemCountLabel(count: number): string {
  return count === 1 ? '1 producto' : `${count} productos`;
}

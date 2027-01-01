import { notFound } from 'next/navigation';
import { z } from 'zod';
import {
  type SharedWishlistDto,
  type WishlistDetailDto,
  type WishlistSummaryDto,
} from '@/generated/store/model';
import { ApiError } from '@/lib/api/problem';
import { shopFetch } from '@/lib/server/shop';
import { SHARE_TOKEN } from './schema';

async function orNotFound<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400 || error.status === 422)) {
      notFound();
    }
    throw error;
  }
}

export function myWishlists(): Promise<WishlistSummaryDto[]> {
  return shopFetch<WishlistSummaryDto[]>('/customers/me/wishlists', { auth: 'required' });
}

export async function myWishlist(wishlistId: string): Promise<WishlistDetailDto> {
  if (!z.uuid().safeParse(wishlistId).success) notFound();
  return orNotFound(() =>
    shopFetch<WishlistDetailDto>(`/customers/me/wishlists/${wishlistId}`, { auth: 'required' }),
  );
}

/** Lista compartida por enlace (sin sesión). */
export async function sharedWishlist(shareToken: string): Promise<SharedWishlistDto> {
  if (!SHARE_TOKEN.test(shareToken)) notFound();
  return orNotFound(() =>
    shopFetch<SharedWishlistDto>(`/store/wishlists/shared/${shareToken}`, { auth: 'none', cartToken: null }),
  );
}

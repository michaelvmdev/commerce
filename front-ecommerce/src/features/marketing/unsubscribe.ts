import { type UnsubscribeDto } from '@/generated/store/model';
import { ApiError } from '@/lib/api/problem';
import { shopFetch } from '@/lib/server/shop';

export const UNSUBSCRIBE_TOKEN_MAX = 200;

export function validUnsubscribeToken(token: string | undefined): token is string {
  return token !== undefined && token !== '' && token.length <= UNSUBSCRIBE_TOKEN_MAX;
}

/** A quién corresponde el enlace de baja (correo enmascarado) o null si no es válido. */
export async function unsubscribeInfo(token: string | undefined): Promise<UnsubscribeDto | null> {
  if (!validUnsubscribeToken(token)) return null;
  try {
    return await shopFetch<UnsubscribeDto>(`/store/unsubscribe?token=${encodeURIComponent(token)}`, {
      auth: 'none',
      cartToken: null,
    });
  } catch (error) {
    if (error instanceof ApiError && [400, 404, 422].includes(error.status)) return null;
    throw error;
  }
}

'use server';

import { type UnsubscribeDto } from '@/generated/store/model';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import { validUnsubscribeToken } from './unsubscribe';

/** Baja del marketing por correo con el token del enlace (los correos de pedidos siguen). */
export async function unsubscribe(token: string): Promise<ActionResult<UnsubscribeDto>> {
  if (!validUnsubscribeToken(token)) return invalid('El enlace no es válido.');
  const result = await shopCall<UnsubscribeDto>(`/store/unsubscribe?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    auth: 'none',
    cartToken: null,
  });
  return result.ok ? ok(result.value) : failure(result.problem, { session: false });
}

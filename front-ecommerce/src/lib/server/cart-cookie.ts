import { cookies } from 'next/headers';
import { secureCookies } from './env';
import { readSession, writeCartToken } from './session';

/** Guarda el token del carrito de invitado que el backend devuelve al crearlo. */
export async function keepCartToken(cartToken: string | null | undefined): Promise<void> {
  if (typeof cartToken !== 'string' || cartToken === '') return;
  const jar = await cookies();
  if (readSession(jar).accessToken !== null) return;
  writeCartToken(jar, cartToken, secureCookies());
}

export async function signedIn(): Promise<boolean> {
  return readSession(await cookies()).accessToken !== null;
}

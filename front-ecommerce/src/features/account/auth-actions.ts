'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { clientInfoOf } from '@/lib/server/client-info';
import { customerLogin, customerLogout, customerRegister } from '@/lib/server/customer-auth';
import { secureCookies } from '@/lib/server/env';
import {
  clearSession,
  type CustomerSession,
  forgetCartToken,
  readSession,
  safeNextPath,
  writeSession,
} from '@/lib/server/session';
import { shopCall } from '@/lib/server/shop';
import {
  forgotSchema,
  type LoginForm,
  loginSchema,
  type RegisterForm,
  registerSchema,
  resetSchema,
  type ResetForm,
} from './schemas';

/**
 * Inicio de sesión y registro del cliente. Al abrir la sesión, el carrito de invitado de este
 * navegador se fusiona con el de la cuenta (con tope por línea) y su cookie se borra.
 */
async function startSession(session: CustomerSession): Promise<void> {
  const jar = await cookies();
  const guestCart = readSession(jar).cartToken;
  writeSession(jar, session, secureCookies());
  if (guestCart === null) return;
  await shopCall('/store/cart/merge', {
    method: 'POST',
    auth: 'none',
    cartToken: guestCart,
    headers: { authorization: `Bearer ${session.accessToken}` },
  });
  forgetCartToken(jar);
}

export async function signIn(form: LoginForm, next?: string): Promise<ActionResult<{ next: string }>> {
  const parsed = loginSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa los datos.');
  const result = await customerLogin(parsed.data, clientInfoOf(await headers()));
  if (!result.ok) return failure(result.problem, { session: false });
  await startSession(result.value);
  return ok({ next: safeNextPath(next) });
}

export async function signUp(form: RegisterForm, next?: string): Promise<ActionResult<{ next: string }>> {
  const parsed = registerSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa los datos.');
  const { phone, ...rest } = parsed.data;
  const result = await customerRegister(
    { ...rest, ...(phone === '' ? {} : { phone }) },
    clientInfoOf(await headers()),
  );
  if (!result.ok) return failure(result.problem);
  await startSession(result.value);
  return ok({ next: safeNextPath(next) });
}

export async function signOut(): Promise<never> {
  const jar = await cookies();
  const stored = readSession(jar);
  if (stored.refreshToken !== null && stored.csrfToken !== null) {
    await customerLogout(
      { refreshToken: stored.refreshToken, csrfToken: stored.csrfToken },
      clientInfoOf(await headers()),
    );
  }
  clearSession(jar);
  redirect('/');
}

/** Siempre responde igual (202) exista o no la cuenta: no revela qué correos están registrados. */
export async function requestPasswordReset(email: string): Promise<ActionResult> {
  const parsed = forgotSchema.safeParse({ email });
  if (!parsed.success) return invalid('Escribe un correo válido.');
  const result = await shopCall('/customers/auth/password/forgot', {
    method: 'POST',
    auth: 'none',
    cartToken: null,
    body: parsed.data,
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function resetPassword(token: string, form: ResetForm): Promise<ActionResult> {
  const parsed = resetSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa la contraseña.');
  if (token.length < 10 || token.length > 500) return invalid('El enlace no es válido. Pide uno nuevo.');
  const result = await shopCall('/customers/auth/password/reset', {
    method: 'POST',
    auth: 'none',
    cartToken: null,
    body: { token, newPassword: parsed.data.password },
  });
  if (!result.ok) return failure(result.problem);
  // El backend cierra todas las sesiones de la cuenta: también la de este navegador.
  clearSession(await cookies());
  return ok(null);
}

export async function verifyEmail(token: string): Promise<ActionResult> {
  if (token.length < 10 || token.length > 500) return invalid('El enlace no es válido.');
  const result = await shopCall('/customers/auth/verify-email', {
    method: 'POST',
    auth: 'none',
    cartToken: null,
    body: { token },
  });
  return result.ok ? ok(null) : failure(result.problem);
}

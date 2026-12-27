'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { type z } from 'zod';
import { type ProblemDetails } from '@/lib/api/problem';
import { clientInfoOf } from '@/lib/server/client-info';
import { secureCookies } from '@/lib/server/env';
import {
  erpChangePassword,
  erpConfirmTotp,
  erpLogin,
  erpLogout,
  erpStartTotp,
  type TotpEnrollment,
} from '@/lib/server/erp-auth';
import { refreshSession } from '@/lib/server/refresh';
import { clearSession, pendingStepPath, readSession, safeNextPath, writeSession } from '@/lib/server/session';
import { authErrorMessage } from './messages';
import { changePasswordSchema, loginSchema, totpCodeSchema } from './schemas';

export type ActionResult<T = null> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

function failure(problem: ProblemDetails): ActionResult<never> {
  return { ok: false, code: problem.code ?? null, message: authErrorMessage(problem) };
}

function invalid(error: z.ZodError): ActionResult<never> {
  return { ok: false, code: 'request.validation', message: error.issues[0]?.message ?? 'Datos inválidos' };
}

async function client() {
  return clientInfoOf(await headers());
}

/**
 * Inicia sesión. Si la cuenta tiene 2FA, el ERP responde `iam.totp_required` y el formulario
 * pide el código y vuelve a enviar todo. Con éxito guarda las cookies y redirige (a `next`, o
 * al paso pendiente: cambiar la contraseña o activar el 2FA).
 */
export async function loginAction(input: z.input<typeof loginSchema>, next?: string): Promise<ActionResult> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { email, password, totpCode } = parsed.data;
  const result = await erpLogin({ email, password, ...(totpCode ? { totpCode } : {}) }, await client());
  if (!result.ok) return failure(result.problem);
  writeSession(await cookies(), result.value, secureCookies());
  redirect(pendingStepPath(result.value.pending) ?? safeNextPath(next));
}

export async function logoutAction(): Promise<void> {
  const jar = await cookies();
  const stored = readSession(jar);
  if (stored.refreshToken !== null && stored.csrfToken !== null) {
    await erpLogout({ refreshToken: stored.refreshToken, csrfToken: stored.csrfToken }, await client());
  }
  clearSession(jar);
  redirect('/login');
}

async function bearer(): Promise<string> {
  const token = readSession(await cookies()).accessToken;
  if (token === null) redirect('/login');
  return token;
}

/** Cambia la contraseña: el ERP cierra las demás sesiones y abre una nueva. */
export async function changePasswordAction(
  input: z.input<typeof changePasswordSchema>,
): Promise<ActionResult> {
  const parsed = changePasswordSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const result = await erpChangePassword(
    await bearer(),
    { currentPassword: parsed.data.currentPassword, newPassword: parsed.data.newPassword },
    await client(),
  );
  if (!result.ok) return failure(result.problem);
  writeSession(await cookies(), result.value, secureCookies());
  redirect(pendingStepPath(result.value.pending) ?? '/');
}

/** Empieza a activar el 2FA: secreto y URI `otpauth://` para el código QR. */
export async function startTotpAction(): Promise<ActionResult<TotpEnrollment>> {
  const result = await erpStartTotp(await bearer(), await client());
  return result.ok ? { ok: true, value: result.value } : failure(result.problem);
}

/**
 * Confirma el 2FA con un código de la app. El token vigente aún trae el paso pendiente: se
 * renueva la sesión para obtener uno sin él.
 */
export async function confirmTotpAction(input: z.input<typeof totpCodeSchema>): Promise<ActionResult> {
  const parsed = totpCodeSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const info = await client();
  const confirmed = await erpConfirmTotp(await bearer(), parsed.data.code, info);
  if (!confirmed.ok) return failure(confirmed.problem);

  const jar = await cookies();
  const stored = readSession(jar);
  if (stored.refreshToken === null || stored.csrfToken === null) redirect('/login');
  const refreshed = await refreshSession(stored.refreshToken, stored.csrfToken, info);
  if (!refreshed.ok) redirect('/login');
  writeSession(jar, refreshed.value, secureCookies());
  redirect(pendingStepPath(refreshed.value.pending) ?? '/');
}

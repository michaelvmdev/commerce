import { type ProblemDetails, problemOf } from '../api/problem';
import { type ClientInfo, upstreamClientHeaders } from './client-info';
import { serverEnv } from './env';
import { type ErpSession, isPendingStep } from './session';

/** Nombres de las cookies que fija el `iam` del ERP (`session-cookies.ts` de back-erp). */
const ERP_REFRESH_COOKIE = 'erp_refresh';
const ERP_CSRF_COOKIE = 'erp_csrf';
const TIMEOUT_MS = 10_000;

export type AuthResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: ProblemDetails };

export interface ParsedCookie {
  readonly value: string;
  readonly expires: Date | null;
}

/** Lee las cabeceras `Set-Cookie` (nombre → valor y vencimiento). */
export function parseSetCookies(lines: readonly string[]): Map<string, ParsedCookie> {
  const cookies = new Map<string, ParsedCookie>();
  for (const line of lines) {
    const [pair = '', ...attributes] = line.split(';');
    const separator = pair.indexOf('=');
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    let value = pair.slice(separator + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Se deja tal cual.
    }
    let expires: Date | null = null;
    for (const attribute of attributes) {
      const [key = '', ...rest] = attribute.split('=');
      if (key.trim().toLowerCase() === 'expires') {
        const date = new Date(rest.join('=').trim());
        if (!Number.isNaN(date.getTime())) expires = date;
      }
    }
    cookies.set(name, { value, expires });
  }
  return cookies;
}

interface SessionBody {
  readonly accessToken?: unknown;
  readonly accessTokenExpiresAt?: unknown;
  readonly pending?: unknown;
}

/** Arma la sesión con el cuerpo (`SessionResponseDto`) y las cookies de la respuesta del ERP. */
export function sessionFromResponse(body: SessionBody, setCookies: readonly string[]): ErpSession | null {
  const cookies = parseSetCookies(setCookies);
  const refresh = cookies.get(ERP_REFRESH_COOKIE);
  const csrf = cookies.get(ERP_CSRF_COOKIE);
  const expiresAt =
    typeof body.accessTokenExpiresAt === 'string' ? new Date(body.accessTokenExpiresAt) : null;
  if (
    typeof body.accessToken !== 'string' ||
    expiresAt === null ||
    Number.isNaN(expiresAt.getTime()) ||
    refresh === undefined ||
    refresh.value === '' ||
    csrf === undefined ||
    csrf.value === ''
  ) {
    return null;
  }
  return {
    accessToken: body.accessToken,
    accessTokenExpiresAt: expiresAt,
    refreshToken: refresh.value,
    refreshTokenExpiresAt: refresh.expires,
    csrfToken: csrf.value,
    pending: Array.isArray(body.pending) ? body.pending.filter(isPendingStep) : [],
  };
}

interface AuthCall {
  readonly path: string;
  readonly client: ClientInfo;
  readonly body?: unknown;
  readonly bearer?: string;
  readonly refresh?: { readonly refreshToken: string; readonly csrfToken: string };
}

function unavailable(detail: string): ProblemDetails {
  return { status: 503, code: 'bff.upstream_unavailable', title: 'Servicio no disponible', detail };
}

async function callAuth(call: AuthCall): Promise<Response | ProblemDetails> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...upstreamClientHeaders(call.client),
  };
  if (call.body !== undefined) headers['content-type'] = 'application/json';
  if (call.bearer !== undefined) headers.authorization = `Bearer ${call.bearer}`;
  if (call.refresh !== undefined) {
    headers.cookie = `${ERP_REFRESH_COOKIE}=${encodeURIComponent(call.refresh.refreshToken)}; ${ERP_CSRF_COOKIE}=${encodeURIComponent(call.refresh.csrfToken)}`;
    headers['x-csrf-token'] = call.refresh.csrfToken;
  }
  try {
    return await fetch(`${serverEnv().ERP_API_URL}${call.path}`, {
      method: 'POST',
      headers,
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return unavailable('El ERP no respondió. Intenta de nuevo en unos segundos.');
  }
}

async function sessionCall(call: AuthCall): Promise<AuthResult<ErpSession>> {
  const response = await callAuth(call);
  if (!(response instanceof Response)) return { ok: false, problem: response };
  if (!response.ok) return { ok: false, problem: await problemOf(response) };
  const body = (await response.json().catch(() => ({}))) as SessionBody;
  const session = sessionFromResponse(body, response.headers.getSetCookie());
  return session === null
    ? { ok: false, problem: unavailable('El ERP respondió sin la sesión esperada.') }
    : { ok: true, value: session };
}

export interface LoginInput {
  readonly email: string;
  readonly password: string;
  readonly totpCode?: string;
}

export function erpLogin(input: LoginInput, client: ClientInfo): Promise<AuthResult<ErpSession>> {
  return sessionCall({ path: '/auth/login', client, body: input });
}

export function erpRefresh(
  refresh: { readonly refreshToken: string; readonly csrfToken: string },
  client: ClientInfo,
): Promise<AuthResult<ErpSession>> {
  return sessionCall({ path: '/auth/refresh', client, refresh });
}

export function erpChangePassword(
  bearer: string,
  input: { readonly currentPassword: string; readonly newPassword: string },
  client: ClientInfo,
): Promise<AuthResult<ErpSession>> {
  return sessionCall({ path: '/auth/password', client, bearer, body: input });
}

/** Revoca la sesión en el ERP; si falla, la cookie del BFF se borra igual. */
export async function erpLogout(
  refresh: { readonly refreshToken: string; readonly csrfToken: string },
  client: ClientInfo,
): Promise<void> {
  const response = await callAuth({ path: '/auth/logout', client, refresh });
  if (response instanceof Response) await response.body?.cancel();
}

export interface TotpEnrollment {
  readonly secret: string;
  readonly otpauthUri: string;
}

export async function erpStartTotp(bearer: string, client: ClientInfo): Promise<AuthResult<TotpEnrollment>> {
  const response = await callAuth({ path: '/auth/totp/enrollment', client, bearer });
  if (!(response instanceof Response)) return { ok: false, problem: response };
  if (!response.ok) return { ok: false, problem: await problemOf(response) };
  const body = (await response.json()) as TotpEnrollment;
  return { ok: true, value: { secret: body.secret, otpauthUri: body.otpauthUri } };
}

export async function erpConfirmTotp(
  bearer: string,
  code: string,
  client: ClientInfo,
): Promise<AuthResult<null>> {
  const response = await callAuth({ path: '/auth/totp/enrollment/confirm', client, bearer, body: { code } });
  if (!(response instanceof Response)) return { ok: false, problem: response };
  if (!response.ok) return { ok: false, problem: await problemOf(response) };
  return { ok: true, value: null };
}

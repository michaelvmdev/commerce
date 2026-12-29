import { type ProblemDetails, problemOf } from '../api/problem';
import { type ClientInfo, upstreamClientHeaders } from './client-info';
import { serverEnv } from './env';
import { type CustomerSession } from './session';

/** Cookies que fija back-ecommerce (`customers`, «Clientes: cuenta y sesión»). */
const SHOP_REFRESH_COOKIE = 'shop_refresh';
const SHOP_CSRF_COOKIE = 'shop_csrf';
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
}

/** Arma la sesión con el cuerpo (`SessionResponseDto`) y las cookies de la respuesta. */
export function sessionFromResponse(
  body: SessionBody,
  setCookies: readonly string[],
): CustomerSession | null {
  const cookies = parseSetCookies(setCookies);
  const refresh = cookies.get(SHOP_REFRESH_COOKIE);
  const csrf = cookies.get(SHOP_CSRF_COOKIE);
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
  };
}

export interface RefreshPair {
  readonly refreshToken: string;
  readonly csrfToken: string;
}

interface AuthCall {
  readonly path: string;
  readonly client: ClientInfo;
  readonly body?: unknown;
  readonly bearer?: string;
  readonly refresh?: RefreshPair;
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
    headers.cookie = `${SHOP_REFRESH_COOKIE}=${encodeURIComponent(call.refresh.refreshToken)}; ${SHOP_CSRF_COOKIE}=${encodeURIComponent(call.refresh.csrfToken)}`;
    headers['x-csrf-token'] = call.refresh.csrfToken;
  }
  try {
    return await fetch(`${serverEnv().API_URL}${call.path}`, {
      method: 'POST',
      headers,
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return unavailable('La tienda no respondió. Intenta de nuevo en unos segundos.');
  }
}

async function sessionCall(call: AuthCall): Promise<AuthResult<CustomerSession>> {
  const response = await callAuth(call);
  if (!(response instanceof Response)) return { ok: false, problem: response };
  if (!response.ok) return { ok: false, problem: await problemOf(response) };
  const body = (await response.json().catch(() => ({}))) as SessionBody;
  const session = sessionFromResponse(body, response.headers.getSetCookie());
  return session === null
    ? { ok: false, problem: unavailable('La tienda respondió sin la sesión esperada.') }
    : { ok: true, value: session };
}

export interface RegisterInput {
  readonly email: string;
  readonly password: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone?: string;
  readonly acceptTerms: boolean;
  readonly acceptPrivacy: boolean;
  readonly marketingEmail: boolean;
}

export function customerRegister(
  input: RegisterInput,
  client: ClientInfo,
): Promise<AuthResult<CustomerSession>> {
  return sessionCall({ path: '/customers/auth/register', client, body: input });
}

export function customerLogin(
  input: { readonly email: string; readonly password: string },
  client: ClientInfo,
): Promise<AuthResult<CustomerSession>> {
  return sessionCall({ path: '/customers/auth/login', client, body: input });
}

export function customerRefresh(
  refresh: RefreshPair,
  client: ClientInfo,
): Promise<AuthResult<CustomerSession>> {
  return sessionCall({ path: '/customers/auth/refresh', client, refresh });
}

/** Cambia la contraseña con la actual: el backend cierra las demás sesiones y abre una nueva. */
export function customerChangePassword(
  bearer: string,
  input: { readonly currentPassword: string; readonly newPassword: string },
  client: ClientInfo,
): Promise<AuthResult<CustomerSession>> {
  return sessionCall({ path: '/customers/me/password', client, bearer, body: input });
}

/** Revoca la sesión en el backend; si falla, las cookies del BFF se borran igual. */
export async function customerLogout(refresh: RefreshPair, client: ClientInfo): Promise<void> {
  const response = await callAuth({ path: '/customers/auth/logout', client, refresh });
  if (response instanceof Response) await response.body?.cancel();
}

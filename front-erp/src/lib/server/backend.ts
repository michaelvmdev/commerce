import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { ApiError, problemOf } from '../api/problem';
import { clientInfoOf, upstreamClientHeaders } from './client-info';
import { type Api, apiBaseUrl } from './env';
import { type PendingStep, isPendingStep, readSession } from './session';

const TIMEOUT_MS = 15_000;

type Query = Record<string, string | number | boolean | null | undefined>;

export function withQuery(path: string, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
}

/** Token de la cookie, o al login si no hay (`proxy.ts` ya intentó renovarlo). */
export async function accessToken(): Promise<string> {
  const token = readSession(await cookies()).accessToken;
  if (token === null) redirect('/login');
  return token;
}

/**
 * Llamada a un backend desde un Server Component o una acción del servidor, con la sesión de la
 * cookie. 401 → login; otro error → `ApiError` con el Problem Details.
 */
export async function apiFetch<T>(api: Api, path: string, init: RequestInit = {}): Promise<T> {
  const token = await accessToken();
  const request = new Headers(upstreamClientHeaders(clientInfoOf(await headers())));
  request.set('accept', 'application/json');
  request.set('authorization', `Bearer ${token}`);
  if (init.body !== undefined && init.body !== null) request.set('content-type', 'application/json');
  new Headers(init.headers).forEach((value, key) => request.set(key, value));

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl(api)}${path}`, {
      ...init,
      headers: request,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    const system = api === 'erp' ? 'El ERP' : 'La tienda';
    throw new ApiError({ status: 502, code: 'bff.upstream_unavailable', title: `${system} no respondió` });
  }
  if (response.status === 401) redirect('/login');
  if (!response.ok) throw new ApiError(await problemOf(response));
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export interface CurrentUser {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly totpEnabled: boolean;
  readonly pending: readonly PendingStep[];
}

interface MeResponse {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly roles: string[];
  readonly permissions: string[];
  readonly totpEnabled: boolean;
  readonly pending: unknown[];
}

/** `GET /auth/me` del ERP, una vez por petición. */
export const currentUser = cache(async (): Promise<CurrentUser> => {
  const me = await apiFetch<MeResponse>('erp', '/auth/me');
  return {
    id: me.id,
    email: me.email,
    fullName: me.fullName,
    roles: me.roles,
    permissions: me.permissions,
    totpEnabled: me.totpEnabled,
    pending: me.pending.filter(isPendingStep),
  };
});

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { ApiError, type ProblemDetails, problemOf } from '../api/problem';
import { clientInfoOf, upstreamClientHeaders } from './client-info';
import { serverEnv } from './env';
import { readSession } from './session';
import { type ProfileResponseDto } from '@/generated/store/model';

/**
 * Llamadas a back-ecommerce desde el servidor (Server Components y Server Actions):
 * - `publicGet`: catálogo y contenido, sin cookies y con la caché de datos de Next (ISR).
 * - `shopFetch` / `shopCall`: con la sesión del cliente (`Bearer`) o el carrito de invitado
 *   (`X-Cart-Token`) de las cookies, sin caché.
 */
const TIMEOUT_MS = 15_000;

type Query = Record<string, string | number | boolean | readonly string[] | null | undefined>;

export function withQuery(path: string, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length > 0) params.set(key, value.join(','));
    } else {
      params.set(key, String(value));
    }
  }
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
}

function unavailable(): ApiError {
  return new ApiError({
    status: 502,
    code: 'bff.upstream_unavailable',
    title: 'La tienda no respondió',
    detail: 'Intenta de nuevo en unos segundos.',
  });
}

export interface PublicGetOptions {
  /** Segundos de la caché de datos (ISR). Por defecto 60, como el `s-maxage` del backend. */
  readonly revalidate?: number;
  readonly tags?: readonly string[];
}

/** Lectura pública y cacheable. Error → `ApiError` (404 incluido: la página decide). */
export async function publicGet<T>(path: string, options: PublicGetOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${serverEnv().API_URL}${path}`, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      next: { revalidate: options.revalidate ?? 60, tags: [...(options.tags ?? [])] },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw unavailable();
  }
  if (response.status === 301) {
    const body = (await response.json().catch(() => ({}))) as { slug?: unknown };
    throw new ApiError({
      status: 301,
      code: 'bff.moved',
      title: 'Movido',
      slug: typeof body.slug === 'string' ? body.slug : null,
    });
  }
  if (!response.ok) throw new ApiError(await problemOf(response));
  return (await response.json()) as T;
}

export type Auth = 'none' | 'optional' | 'required';

export interface ShopInit extends Omit<RequestInit, 'body'> {
  readonly body?: unknown;
  /** `optional` (por defecto): con sesión si hay; `required`: sin sesión, al login. */
  readonly auth?: Auth;
  /**
   * Token del carrito a mandar. Por defecto, el de la cookie solo si no hay sesión (con sesión
   * manda el JWT). `null` no manda ninguno.
   */
  readonly cartToken?: string | null;
  /** Enlace firmado de un pedido de invitado (`X-Order-Token`). */
  readonly orderToken?: string | null;
  readonly idempotencyKey?: string;
}

export type ShopResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: ProblemDetails };

async function request(path: string, init: ShopInit): Promise<{ response: Response; signedIn: boolean }> {
  const { body, auth = 'optional', cartToken, orderToken, idempotencyKey, headers: extra, ...rest } = init;
  const stored = readSession(await cookies());
  const bearer = auth === 'none' ? null : stored.accessToken;
  if (auth === 'required' && bearer === null) redirect('/ingresar');

  const outgoing = new Headers(upstreamClientHeaders(clientInfoOf(await headers())));
  outgoing.set('accept', 'application/json');
  if (bearer !== null) outgoing.set('authorization', `Bearer ${bearer}`);
  const cart = cartToken !== undefined ? cartToken : bearer === null ? stored.cartToken : null;
  if (cart !== null) outgoing.set('x-cart-token', cart);
  if (orderToken) outgoing.set('x-order-token', orderToken);
  if (idempotencyKey !== undefined) outgoing.set('idempotency-key', idempotencyKey);
  if (body !== undefined) outgoing.set('content-type', 'application/json');
  new Headers(extra).forEach((value, key) => outgoing.set(key, value));

  try {
    const response = await fetch(`${serverEnv().API_URL}${path}`, {
      ...rest,
      headers: outgoing,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { response, signedIn: bearer !== null };
  } catch {
    throw unavailable();
  }
}

async function bodyOf<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

/** Para Server Components: error → `ApiError`; sesión vencida en una página de la cuenta → login. */
export async function shopFetch<T>(path: string, init: ShopInit = {}): Promise<T> {
  const { response, signedIn } = await request(path, init);
  if (response.status === 401 && signedIn && init.auth === 'required') redirect('/ingresar');
  if (!response.ok) throw new ApiError(await problemOf(response));
  return bodyOf<T>(response);
}

/** Para Server Actions: nunca lanza por un error del backend (sí por `redirect`). */
export async function shopCall<T>(path: string, init: ShopInit = {}): Promise<ShopResult<T>> {
  let result: { response: Response; signedIn: boolean };
  try {
    result = await request(path, init);
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, problem: error.problem };
    throw error;
  }
  const { response } = result;
  if (!response.ok) return { ok: false, problem: await problemOf(response) };
  return { ok: true, value: await bodyOf<T>(response) };
}

export type CurrentCustomer = ProfileResponseDto;

/** El cliente de la sesión, una vez por petición; null sin sesión o si venció. */
export const currentCustomer = cache(async (): Promise<CurrentCustomer | null> => {
  const stored = readSession(await cookies());
  if (stored.accessToken === null) return null;
  const result = await shopCall<CurrentCustomer>('/customers/me');
  return result.ok ? result.value : null;
});

/** Para las páginas de la cuenta: sin sesión, al login con la vuelta a `next`. */
export async function requireCustomer(next: string): Promise<CurrentCustomer> {
  const customer = await currentCustomer();
  if (customer === null) redirect(`/ingresar?next=${encodeURIComponent(next)}`);
  return customer;
}

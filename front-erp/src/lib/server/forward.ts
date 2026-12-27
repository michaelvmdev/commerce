import { type NextRequest } from 'next/server';
import { clientInfoOf, upstreamClientHeaders } from './client-info';
import { type Api, apiBaseUrl } from './env';
import { ACCESS_COOKIE } from './session';

/**
 * BFF genérico: `/api/erp/<ruta>` → `${ERP_API_URL}/<ruta>` y `/api/store/<ruta>` →
 * `${ECOMMERCE_API_URL}/<ruta>`, con el JWT de la cookie como `Bearer`. Devuelve estado, cuerpo
 * y cabeceras del backend (Problem Details incluido) y nunca sus cookies.
 */
const TIMEOUT_MS = 30_000;

/** Cabeceras del navegador que pasan al backend. */
const REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'idempotency-key',
  'if-match',
  'if-none-match',
];

/** Cabeceras del backend que no se devuelven (de transporte, o que `fetch` ya resolvió). */
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'set-cookie',
  'server',
  'x-powered-by',
]);

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function problem(status: number, code: string, title: string, detail?: string): Response {
  return Response.json(
    { type: 'about:blank', status, code, title, ...(detail === undefined ? {} : { detail }) },
    { status, headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store' } },
  );
}

/**
 * Qué rutas del backend se pueden pedir desde el navegador. Quedan fuera la sesión (la manejan
 * las acciones del servidor), los endpoints entre sistemas y los de Cron; en la tienda, solo el
 * backoffice y los archivos (la parte pública la usa el front de la tienda).
 */
export function isForwardable(api: Api, segments: readonly string[], method: string): boolean {
  if (segments.length === 0 || segments.some((s) => s === '' || s === '.' || s === '..')) return false;
  const [first, second] = segments;
  if (api === 'store') return first === 'backoffice' || first === 'files';
  if (first === 'auth') return method === 'GET' && second === 'me' && segments.length === 2;
  return !['internal', 'integration', 'stock-reservations', '.well-known', 'health'].includes(first ?? '');
}

/** Peticiones que cambian datos: deben venir de una página de este mismo sitio (CSRF). */
export function isSameOrigin(request: Pick<Request, 'headers' | 'method'>, origin: string): boolean {
  if (!UNSAFE_METHODS.has(request.method)) return true;
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return false;
  const from = request.headers.get('origin');
  return from === origin;
}

export function targetUrl(base: string, segments: readonly string[], search: string): string {
  return `${base}/${segments.map((segment) => encodeURIComponent(segment)).join('/')}${search}`;
}

export function responseHeaders(upstream: Headers): Headers {
  const headers = new Headers();
  upstream.forEach((value, key) => {
    if (!DROPPED_RESPONSE_HEADERS.has(key.toLowerCase())) headers.set(key, value);
  });
  // Datos del personal: ni el navegador ni un CDN los guardan.
  headers.set('cache-control', 'private, no-store');
  return headers;
}

export async function forward(
  api: Api,
  request: NextRequest,
  segments: readonly string[],
): Promise<Response> {
  if (!isForwardable(api, segments, request.method)) {
    return problem(404, 'bff.not_found', 'Ruta no disponible desde el backoffice');
  }
  if (!isSameOrigin(request, request.nextUrl.origin)) {
    return problem(403, 'bff.cross_origin', 'Petición rechazada', 'La petición no viene del backoffice.');
  }
  const token = request.cookies.get(ACCESS_COOKIE)?.value;
  if (token === undefined || token === '') {
    return problem(401, 'bff.session_required', 'Sesión vencida', 'Vuelve a iniciar sesión.');
  }

  const headers = new Headers(upstreamClientHeaders(clientInfoOf(request.headers)));
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('authorization', `Bearer ${token}`);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  let upstream: Response;
  try {
    upstream = await fetch(targetUrl(apiBaseUrl(api), segments, request.nextUrl.search), {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    const system = api === 'erp' ? 'El ERP' : 'La tienda';
    return problem(502, 'bff.upstream_unavailable', 'Servicio no disponible', `${system} no respondió.`);
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders(upstream.headers) });
}

import { type NextRequest, NextResponse } from 'next/server';
import { clientInfoOf } from './lib/server/client-info';
import { secureCookies } from './lib/server/env';
import { isSessionGone, refreshSession } from './lib/server/refresh';
import {
  ACCESS_COOKIE,
  CSRF_COOKIE,
  REFRESH_COOKIE,
  clearSession,
  guestOrdersWith,
  needsRefresh,
  ORDER_ACCESS_TOKEN,
  readSession,
  writeGuestOrders,
  writeSession,
} from './lib/server/session';

/**
 * Único lugar donde se renueva la sesión del cliente (ver `refresh.ts`). Antes de cada página: si
 * el token de acceso vence en menos de 2 minutos y hay refresh token, lo renueva y lo deja en la
 * petición (para los Server Components y las acciones) y en la respuesta (para el navegador).
 * La tienda es pública: sin sesión solo `/cuenta/*` lleva al login.
 *
 * Además reenvía la **baja en un clic** (RFC 8058): Gmail y Yahoo hacen `POST /baja?token=…`, la
 * misma URL que la página de baja; el POST va a `/api/baja`. Y guarda el enlace firmado del pedido
 * de un invitado que llega por correo (`/pedido/<id>?acceso=…`) antes de mostrar la página.
 */
const PUBLIC_ACCOUNT_PATHS = new Set(['/cuenta/verificar-correo', '/cuenta/restablecer-contrasena']);

export function isProtected(pathname: string): boolean {
  return (pathname === '/cuenta' || pathname.startsWith('/cuenta/')) && !PUBLIC_ACCOUNT_PATHS.has(pathname);
}

function isPrefetch(request: NextRequest): boolean {
  return request.headers.has('next-router-prefetch') || request.headers.get('purpose') === 'prefetch';
}

function toLogin(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const response = NextResponse.redirect(
    new URL(`/ingresar?next=${encodeURIComponent(pathname + search)}`, request.url),
  );
  clearSession(response.cookies);
  return response;
}

const ORDER_PAGE = /^\/pedido\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Enlace al pedido de un invitado desde un correo: `/pedido/<id>?acceso=<enlace firmado>`. Devuelve
 * el pedido y el enlace (null si no tiene forma válida) o undefined si no es esa URL.
 */
export function guestOrderLink(
  pathname: string,
  search: URLSearchParams,
): { readonly orderId: string; readonly accessToken: string | null } | undefined {
  const match = ORDER_PAGE.exec(pathname);
  const token = search.get('acceso');
  if (match === null || token === null) return undefined;
  return { orderId: match[1]!.toLowerCase(), accessToken: ORDER_ACCESS_TOKEN.test(token) ? token : null };
}

/** Guarda el enlace en `sf_orders` y lo quita de la URL (no queda en el historial ni en el Referer). */
function rememberOrderLink(request: NextRequest, link: { orderId: string; accessToken: string | null }) {
  const clean = new URL(request.nextUrl.pathname, request.url);
  request.nextUrl.searchParams.forEach((value, key) => {
    if (key !== 'acceso') clean.searchParams.append(key, value);
  });
  const response = NextResponse.redirect(clean);
  response.headers.set('Referrer-Policy', 'no-referrer');
  if (link.accessToken !== null) {
    writeGuestOrders(
      response.cookies,
      guestOrdersWith(request.cookies, { orderId: link.orderId, accessToken: link.accessToken }),
      secureCookies(),
    );
  }
  return response;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  if (pathname === '/baja' && request.method === 'POST') {
    return NextResponse.rewrite(new URL(`/api/baja${request.nextUrl.search}`, request.url));
  }
  const link = guestOrderLink(pathname, request.nextUrl.searchParams);
  if (link !== undefined && !isPrefetch(request)) return rememberOrderLink(request, link);

  const stored = readSession(request.cookies);
  const guarded = isProtected(pathname);
  if (!needsRefresh(stored.accessToken, Date.now())) return NextResponse.next();

  if (stored.refreshToken === null || stored.csrfToken === null) {
    if (guarded) return toLogin(request);
    if (stored.accessToken === null) return NextResponse.next();
    // Token vencido sin forma de renovarlo: se borra para no mandarlo al backend.
    request.cookies.delete(ACCESS_COOKIE);
    const response = NextResponse.next({ request: { headers: request.headers } });
    clearSession(response.cookies);
    return response;
  }
  // Una precarga no renueva (evita dos renovaciones a la vez); la navegación real lo hará.
  if (isPrefetch(request)) return NextResponse.next();

  const result = await refreshSession(stored.refreshToken, stored.csrfToken, clientInfoOf(request.headers));
  if (!result.ok) {
    if (!isSessionGone(result.problem.status)) return NextResponse.next(); // la tienda caída
    if (guarded) return toLogin(request);
    request.cookies.delete(ACCESS_COOKIE);
    request.cookies.delete(REFRESH_COOKIE);
    request.cookies.delete(CSRF_COOKIE);
    const response = NextResponse.next({ request: { headers: request.headers } });
    clearSession(response.cookies);
    return response;
  }

  const session = result.value;
  request.cookies.set(ACCESS_COOKIE, session.accessToken);
  request.cookies.set(REFRESH_COOKIE, session.refreshToken);
  request.cookies.set(CSRF_COOKIE, session.csrfToken);
  const response = NextResponse.next({ request: { headers: request.headers } });
  writeSession(response.cookies, session, secureCookies());
  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|media/|feeds/|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)',
  ],
};

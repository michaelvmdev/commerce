import { type NextRequest, NextResponse } from 'next/server';
import { clientInfoOf } from './lib/server/client-info';
import { secureCookies } from './lib/server/env';
import { isSessionGone, refreshSession } from './lib/server/refresh';
import {
  ACCESS_COOKIE,
  CSRF_COOKIE,
  REFRESH_COOKIE,
  clearSession,
  needsRefresh,
  readSession,
  writeSession,
} from './lib/server/session';

/**
 * Único lugar donde se renueva la sesión (ver `refresh.ts`). Antes de cada página o llamada al
 * BFF: si el token de acceso vence en menos de 2 minutos lo renueva y lo deja en la petición
 * (para los Server Components y los route handlers) y en la respuesta (para el navegador). Sin
 * sesión, una página lleva al login con `next` y una llamada a `/api` responde 401.
 */
const PUBLIC_PATHS = new Set(['/login']);

function isPrefetch(request: NextRequest): boolean {
  return request.headers.has('next-router-prefetch') || request.headers.get('purpose') === 'prefetch';
}

function unauthenticated(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const response = pathname.startsWith('/api/')
    ? NextResponse.json(
        { type: 'about:blank', status: 401, code: 'bff.session_required', title: 'Sesión vencida' },
        { status: 401, headers: { 'content-type': 'application/problem+json' } },
      )
    : NextResponse.redirect(
        new URL(
          pathname === '/' ? '/login' : `/login?next=${encodeURIComponent(pathname + search)}`,
          request.url,
        ),
      );
  clearSession(response.cookies);
  return response;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  const stored = readSession(request.cookies);
  const isPublic = PUBLIC_PATHS.has(pathname);

  if (!needsRefresh(stored.accessToken, Date.now())) {
    // Con sesión vigente el login no tiene sentido.
    return isPublic ? NextResponse.redirect(new URL('/', request.url)) : NextResponse.next();
  }
  if (isPublic) return NextResponse.next();
  if (stored.refreshToken === null || stored.csrfToken === null) return unauthenticated(request);
  // Una precarga no renueva (evita dos renovaciones a la vez); si falla, la navegación real lo hará.
  if (isPrefetch(request)) return NextResponse.next();

  const result = await refreshSession(stored.refreshToken, stored.csrfToken, clientInfoOf(request.headers));
  if (!result.ok) {
    if (isSessionGone(result.problem.status)) return unauthenticated(request);
    // ERP caído: se sigue con lo que hay; la página o el BFF mostrarán el error.
    return NextResponse.next();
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
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt)$).*)'],
};

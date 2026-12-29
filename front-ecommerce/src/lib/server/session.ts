/**
 * Estado del cliente en cookies del dominio de la tienda. Todas son `httpOnly` (el navegador nunca
 * ve un token), `SameSite=Lax` (un enlace de un correo debe abrir con la sesión) y `Secure` en
 * producción:
 * - `sf_access`: JWT de acceso del cliente (15 min), que el BFF manda como `Bearer`.
 * - `sf_refresh` y `sf_csrf`: refresh token y valor CSRF que back-ecommerce fija en sus propias
 *   cookies (`shop_refresh`, `shop_csrf`); el BFF los guarda y los devuelve al renovar o salir.
 * - `sf_cart`: token del carrito de invitado (cabecera `X-Cart-Token`).
 * - `sf_orders`: pedidos de invitado de este navegador con el token del carrito que los originó
 *   (así se pueden ver y pagar aunque después nazca otro carrito).
 */
export const ACCESS_COOKIE = 'sf_access';
export const REFRESH_COOKIE = 'sf_refresh';
export const CSRF_COOKIE = 'sf_csrf';
export const CART_COOKIE = 'sf_cart';
export const GUEST_ORDERS_COOKIE = 'sf_orders';

/** El carrito de invitado vence a los 30 días sin actividad (back-ecommerce). */
const CART_MAX_AGE_S = 30 * 24 * 60 * 60;
/** Pedidos de invitado recordados en este navegador. */
const MAX_GUEST_ORDERS = 10;

export interface CustomerSession {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date | null;
  readonly csrfToken: string;
}

export interface CookieOptions {
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: 'lax';
  readonly path: string;
  readonly expires?: Date;
  readonly maxAge?: number;
}

/** Lo que tienen en común `cookies()` de `next/headers` y `NextResponse.cookies`. */
export interface CookieJar {
  set(name: string, value: string, options: CookieOptions): unknown;
  delete(name: string): unknown;
}

export interface CookieReader {
  get(name: string): { value: string } | undefined;
}

function options(secure: boolean, extra: Partial<CookieOptions> = {}): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', ...extra };
}

export function writeSession(jar: CookieJar, session: CustomerSession, secure: boolean): void {
  jar.set(ACCESS_COOKIE, session.accessToken, options(secure, { expires: session.accessTokenExpiresAt }));
  const refresh = session.refreshTokenExpiresAt === null ? {} : { expires: session.refreshTokenExpiresAt };
  jar.set(REFRESH_COOKIE, session.refreshToken, options(secure, refresh));
  jar.set(CSRF_COOKIE, session.csrfToken, options(secure, refresh));
}

export function clearSession(jar: CookieJar): void {
  jar.delete(ACCESS_COOKIE);
  jar.delete(REFRESH_COOKIE);
  jar.delete(CSRF_COOKIE);
}

export function writeCartToken(jar: CookieJar, token: string, secure: boolean): void {
  jar.set(CART_COOKIE, token, options(secure, { maxAge: CART_MAX_AGE_S }));
}

/** El carrito de invitado pasó a pedido (o se fusionó con el de la cuenta): el siguiente es nuevo. */
export function forgetCartToken(jar: CookieJar): void {
  jar.delete(CART_COOKIE);
}

export interface StoredSession {
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly csrfToken: string | null;
  readonly cartToken: string | null;
}

function valueOf(jar: CookieReader, name: string): string | null {
  const cookie = jar.get(name)?.value;
  return cookie === undefined || cookie === '' ? null : cookie;
}

export function readSession(jar: CookieReader): StoredSession {
  return {
    accessToken: valueOf(jar, ACCESS_COOKIE),
    refreshToken: valueOf(jar, REFRESH_COOKIE),
    csrfToken: valueOf(jar, CSRF_COOKIE),
    cartToken: valueOf(jar, CART_COOKIE),
  };
}

/** Hay sesión de cliente (o se puede renovar). */
export function hasSession(stored: StoredSession): boolean {
  return stored.accessToken !== null || (stored.refreshToken !== null && stored.csrfToken !== null);
}

export interface GuestOrder {
  readonly orderId: string;
  readonly cartToken: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{16,200}$/;

export function readGuestOrders(jar: CookieReader): GuestOrder[] {
  const raw = valueOf(jar, GUEST_ORDERS_COOKIE);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is GuestOrder =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as GuestOrder).orderId === 'string' &&
        UUID.test((item as GuestOrder).orderId) &&
        typeof (item as GuestOrder).cartToken === 'string' &&
        TOKEN.test((item as GuestOrder).cartToken),
    );
  } catch {
    return [];
  }
}

/** Token con el que un invitado ve su pedido, si este navegador lo hizo. */
export function guestOrderToken(jar: CookieReader, orderId: string): string | null {
  return readGuestOrders(jar).find((order) => order.orderId === orderId)?.cartToken ?? null;
}

export function rememberGuestOrder(jar: CookieJar & CookieReader, order: GuestOrder, secure: boolean): void {
  const others = readGuestOrders(jar).filter((item) => item.orderId !== order.orderId);
  const orders = [order, ...others].slice(0, MAX_GUEST_ORDERS);
  jar.set(GUEST_ORDERS_COOKIE, JSON.stringify(orders), options(secure, { maxAge: CART_MAX_AGE_S }));
}

interface TokenClaims {
  readonly exp?: unknown;
  readonly sub?: unknown;
}

/** Lee los claims del JWT **sin verificarlo**: solo para saber cuándo vence. Lo verifica el backend. */
function claimsOf(token: string): TokenClaims | null {
  const payload = token.split('.')[1];
  if (payload === undefined) return null;
  try {
    const json: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof json === 'object' && json !== null ? (json as TokenClaims) : null;
  } catch {
    return null;
  }
}

/** Vencimiento del token de acceso en ms desde epoch, o null si no se puede leer. */
export function accessTokenExpiry(token: string): number | null {
  const exp = claimsOf(token)?.exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
}

/** Se renueva cuando faltan menos de 2 minutos: una página puede tardar en hacer sus llamadas. */
export const REFRESH_MARGIN_MS = 2 * 60 * 1000;

export function needsRefresh(token: string | null, now: number): boolean {
  if (token === null) return true;
  const expiry = accessTokenExpiry(token);
  return expiry === null || expiry - now < REFRESH_MARGIN_MS;
}

/** Destino tras iniciar sesión: solo rutas internas (nada de `//otro.sitio` ni `/api`). */
export function safeNextPath(next: unknown, fallback = '/cuenta'): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return fallback;
  }
  if (/^\/(ingresar|registro)(\/|\?|$)/.test(next) || next.startsWith('/api/')) return fallback;
  return next;
}

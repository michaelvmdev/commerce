/**
 * Sesión del personal en cookies del dominio del backoffice (ADR 0006). Las tres son `httpOnly`
 * y `SameSite=Lax` (un enlace del resumen diario por correo debe abrir con la sesión), y
 * `Secure` en producción:
 * - `bo_access`: JWT de acceso del `iam` del ERP (15 min), que el BFF manda como `Bearer`.
 * - `bo_refresh` y `bo_csrf`: refresh token y valor CSRF que el ERP fija en sus propias cookies
 *   (`erp_refresh`, `erp_csrf`); el BFF los guarda y los devuelve al refrescar o cerrar sesión.
 * El navegador nunca ve ninguno de los tres.
 */
export const ACCESS_COOKIE = 'bo_access';
export const REFRESH_COOKIE = 'bo_refresh';
export const CSRF_COOKIE = 'bo_csrf';

export const PENDING_STEPS = ['password_change', 'totp_enrollment'] as const;
export type PendingStep = (typeof PENDING_STEPS)[number];

export interface ErpSession {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date | null;
  readonly csrfToken: string;
  readonly pending: readonly PendingStep[];
}

export interface CookieOptions {
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: 'lax';
  readonly path: string;
  readonly expires?: Date;
}

/** Lo que tienen en común `cookies()` de `next/headers` y `NextResponse.cookies`. */
export interface CookieJar {
  set(name: string, value: string, options: CookieOptions): unknown;
  delete(name: string): unknown;
}

export interface CookieReader {
  get(name: string): { value: string } | undefined;
}

function options(secure: boolean, expires?: Date): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', ...(expires ? { expires } : {}) };
}

export function writeSession(jar: CookieJar, session: ErpSession, secure: boolean): void {
  jar.set(ACCESS_COOKIE, session.accessToken, options(secure, session.accessTokenExpiresAt));
  const refreshExpiry = session.refreshTokenExpiresAt ?? undefined;
  jar.set(REFRESH_COOKIE, session.refreshToken, options(secure, refreshExpiry));
  jar.set(CSRF_COOKIE, session.csrfToken, options(secure, refreshExpiry));
}

export function clearSession(jar: CookieJar): void {
  jar.delete(ACCESS_COOKIE);
  jar.delete(REFRESH_COOKIE);
  jar.delete(CSRF_COOKIE);
}

export interface StoredSession {
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly csrfToken: string | null;
}

export function readSession(jar: CookieReader): StoredSession {
  const value = (name: string): string | null => {
    const cookie = jar.get(name)?.value;
    return cookie === undefined || cookie === '' ? null : cookie;
  };
  return {
    accessToken: value(ACCESS_COOKIE),
    refreshToken: value(REFRESH_COOKIE),
    csrfToken: value(CSRF_COOKIE),
  };
}

interface TokenClaims {
  readonly exp?: unknown;
  readonly pending?: unknown;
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

export function isPendingStep(value: unknown): value is PendingStep {
  return typeof value === 'string' && (PENDING_STEPS as readonly string[]).includes(value);
}

/** Página donde se resuelve el primer paso pendiente (cambio de contraseña, luego 2FA). */
export function pendingStepPath(pending: readonly string[]): string | null {
  if (pending.includes('password_change')) return '/cuenta/contrasena';
  if (pending.includes('totp_enrollment')) return '/cuenta/2fa';
  return null;
}

/** Destino tras iniciar sesión: solo rutas internas (nada de `//otro.sitio` ni `/api`). */
export function safeNextPath(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return '/';
  }
  if (next === '/login' || next.startsWith('/login?') || next.startsWith('/api/')) return '/';
  return next;
}

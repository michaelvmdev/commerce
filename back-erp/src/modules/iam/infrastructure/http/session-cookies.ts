import { randomBytes, timingSafeEqual } from 'node:crypto';
import { type CookieOptions, type Request, type Response } from 'express';
import { DomainError } from '@commerce/kernel';
import { clientIpOf } from '../../../../shared/infrastructure/http/client-ip';
import { DomainErrorException } from '../../../../shared/infrastructure/http/problem-details';
import { type ClientContext } from '../../domain/refresh-token';

/**
 * Sesión en cookies (CLAUDE.md): refresh token `httpOnly` + `Secure` + `SameSite=Strict`
 * acotado a `/api/v1/auth`, y CSRF por doble envío: cookie legible `erp_csrf` que el
 * BFF devuelve en la cabecera `X-CSRF-Token` al refrescar o cerrar sesión.
 */
export const REFRESH_COOKIE = 'erp_refresh';
export const CSRF_COOKIE = 'erp_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function setSessionCookies(
  response: Response,
  session: { refreshToken: string; refreshTokenExpiresAt: Date },
  secure: boolean,
): void {
  const base: CookieOptions = { secure, sameSite: 'strict', expires: session.refreshTokenExpiresAt };
  response.cookie(REFRESH_COOKIE, session.refreshToken, {
    ...base,
    httpOnly: true,
    path: REFRESH_COOKIE_PATH,
  });
  response.cookie(CSRF_COOKIE, randomBytes(32).toString('base64url'), {
    ...base,
    httpOnly: false,
    path: '/',
  });
}

export function clearSessionCookies(response: Response, secure: boolean): void {
  response.clearCookie(REFRESH_COOKIE, {
    secure,
    sameSite: 'strict',
    httpOnly: true,
    path: REFRESH_COOKIE_PATH,
  });
  response.clearCookie(CSRF_COOKIE, { secure, sameSite: 'strict', path: '/' });
}

/** Rechaza (403) si la cabecera CSRF no coincide con la cookie. */
export function assertCsrf(request: Request): void {
  const cookie = readCookie(request, CSRF_COOKIE);
  const header = request.header(CSRF_HEADER);
  const valid =
    cookie !== undefined &&
    header !== undefined &&
    cookie.length === header.length &&
    timingSafeEqual(Buffer.from(cookie), Buffer.from(header));
  if (!valid) {
    throw new DomainErrorException(
      DomainError.forbidden('auth.csrf_mismatch', `Falta o no coincide la cabecera ${CSRF_HEADER}`),
    );
  }
}

export function clientContext(request: Request): ClientContext {
  return { ip: clientIpOf(request), userAgent: request.header('user-agent')?.slice(0, 500) ?? null };
}

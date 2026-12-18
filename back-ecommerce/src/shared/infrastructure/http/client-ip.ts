import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { type NextFunction, type Request, type Response } from 'express';

/** Cabeceras con las que el BFF de Next informa la IP del navegador. */
export const BFF_SECRET_HEADER = 'x-bff-secret';
export const BFF_CLIENT_IP_HEADER = 'x-client-ip';
/** Vercel la escribe en cada petición y descarta la que mande el cliente. */
const VERCEL_FORWARDED_FOR = 'x-vercel-forwarded-for';

export interface ClientIpOptions {
  readonly trustVercel: boolean;
  readonly proxySecret: string | null;
}

const CLIENT_IP = Symbol('clientIp');
type WithClientIp = Request & { [CLIENT_IP]?: string | null };

/** Quita el prefijo IPv4 mapeado en IPv6 (`::ffff:203.0.113.7` → `203.0.113.7`). */
export function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  return mapped ? mapped[1]! : trimmed.toLowerCase();
}

function validIp(value: string | undefined): string | null {
  if (value === undefined) return null;
  const ip = normalizeIp(value);
  return isIP(ip) === 0 ? null : ip;
}

function sameSecret(given: string, expected: string): boolean {
  // Se comparan los hashes: igual largo siempre y sin filtrar el largo del secreto por el tiempo.
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * IP real del cliente, en este orden:
 * 1. `X-Client-IP` del BFF, solo si trae el secreto compartido (`X-BFF-Secret`);
 * 2. en Vercel, el primer valor de `x-vercel-forwarded-for`;
 * 3. la dirección del socket.
 * Cualquier otra cabecera (`X-Forwarded-For` del cliente) se ignora: se puede falsificar.
 */
export function resolveClientIp(request: Request, options: ClientIpOptions): string | null {
  if (options.proxySecret !== null) {
    const secret = request.header(BFF_SECRET_HEADER);
    if (secret !== undefined && sameSecret(secret, options.proxySecret)) {
      const forwarded = validIp(request.header(BFF_CLIENT_IP_HEADER));
      if (forwarded !== null) return forwarded;
    }
  }
  if (options.trustVercel) {
    const forwarded = validIp(request.header(VERCEL_FORWARDED_FOR)?.split(',')[0]);
    if (forwarded !== null) return forwarded;
  }
  return validIp(request.socket?.remoteAddress ?? request.ip);
}

/** Middleware: resuelve la IP una vez por petición para los logs, el límite por IP y la auditoría. */
export function clientIpMiddleware(options: ClientIpOptions) {
  return (request: Request, _response: Response, next: NextFunction): void => {
    (request as WithClientIp)[CLIENT_IP] = resolveClientIp(request, options);
    next();
  };
}

/** La IP que resolvió el middleware (o la del socket si no pasó por él, p. ej. en pruebas). */
export function clientIpOf(request: Request): string | null {
  const resolved = (request as WithClientIp)[CLIENT_IP];
  return resolved !== undefined ? resolved : validIp(request.socket?.remoteAddress ?? request.ip);
}

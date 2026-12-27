import { type ServerEnv, serverEnv } from './env';

/** Quién hace la petición, para que los backends registren la IP y el navegador reales. */
export interface ClientInfo {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

interface HeaderSource {
  get(name: string): string | null;
}

function firstValue(header: string | null): string | null {
  const value = header?.split(',')[0]?.trim();
  return value === undefined || value === '' ? null : value;
}

/**
 * En Vercel, `x-vercel-forwarded-for` (Vercel descarta el que manda el cliente). Fuera de
 * producción también `x-forwarded-for` o `x-real-ip`, que pone el servidor de desarrollo; en
 * producción fuera de Vercel no se confía en ellos (los podría inventar el cliente).
 */
export function clientInfoOf(headers: HeaderSource, env: ServerEnv = serverEnv()): ClientInfo {
  let ip = firstValue(headers.get('x-vercel-forwarded-for'));
  if (ip === null && env.NODE_ENV !== 'production') {
    ip = firstValue(headers.get('x-forwarded-for')) ?? firstValue(headers.get('x-real-ip'));
  }
  return { ip, userAgent: headers.get('user-agent')?.slice(0, 500) ?? null };
}

/**
 * Cabeceras hacia los backends: con `BFF_PROXY_SECRET` confían en `X-Client-IP` (ver «IP del
 * cliente y límite por IP» en back-ecommerce/CLAUDE.md). Sin secreto ven la IP del BFF.
 */
export function upstreamClientHeaders(
  client: ClientInfo,
  env: ServerEnv = serverEnv(),
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (client.userAgent !== null) headers['user-agent'] = client.userAgent;
  if (env.BFF_PROXY_SECRET !== undefined && client.ip !== null) {
    headers['x-bff-secret'] = env.BFF_PROXY_SECRET;
    headers['x-client-ip'] = client.ip;
  }
  return headers;
}

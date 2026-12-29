import { type ClientInfo } from './client-info';
import { type AuthResult, customerRefresh } from './customer-auth';
import { type CustomerSession } from './session';

/**
 * back-ecommerce rota el refresh token en cada uso y, si recibe uno ya rotado, **revoca toda la
 * familia** (sin periodo de gracia). Dos peticiones del mismo navegador que renuevan a la vez
 * cerrarían la sesión. En esta instancia se evita así:
 * - una sola renovación en curso por refresh token (las demás esperan la misma promesa);
 * - el resultado se recuerda 30 s: una petición que llegó con el token viejo recibe la sesión nueva.
 * Entre instancias distintas de Vercel el riesgo sigue (ADR 0007): por eso solo renueva `proxy.ts`
 * y no las peticiones de precarga.
 */
const REMEMBER_MS = 30_000;

type RefreshResult = AuthResult<CustomerSession>;

const inFlight = new Map<string, Promise<RefreshResult>>();
const recent = new Map<string, { readonly result: RefreshResult; readonly until: number }>();

type Refresher = typeof customerRefresh;

export function refreshSession(
  refreshToken: string,
  csrfToken: string,
  client: ClientInfo,
  now: () => number = Date.now,
  refresher: Refresher = customerRefresh,
): Promise<RefreshResult> {
  for (const [token, entry] of recent) {
    if (entry.until <= now()) recent.delete(token);
  }
  const remembered = recent.get(refreshToken);
  if (remembered !== undefined) return Promise.resolve(remembered.result);

  const running = inFlight.get(refreshToken);
  if (running !== undefined) return running;

  const promise = refresher({ refreshToken, csrfToken }, client)
    .then((result) => {
      // Un error pasajero (la tienda caída) no se recuerda: el siguiente intento vuelve a probar.
      if (result.ok || isSessionGone(result.problem.status)) {
        recent.set(refreshToken, { result, until: now() + REMEMBER_MS });
      }
      return result;
    })
    .finally(() => inFlight.delete(refreshToken));
  inFlight.set(refreshToken, promise);
  return promise;
}

/** 401/403 del refresh: la sesión ya no existe (vencida, revocada o reutilizada). */
export function isSessionGone(status: number): boolean {
  return status === 401 || status === 403;
}

/** Solo para pruebas. */
export function resetRefreshCache(): void {
  inFlight.clear();
  recent.clear();
}

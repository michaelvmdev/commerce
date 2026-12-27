import { ApiError, problemOf } from './problem';

/**
 * Mutador de orval: el navegador llama al BFF (misma origen, cookies `httpOnly` de la sesión).
 * Responde el cuerpo ya leído (JSON, texto o nada) o lanza `ApiError` con el Problem Details.
 * Un 401 significa que la sesión venció: se recarga para que el proxy lleve al login.
 */
export async function bffFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...options, credentials: 'same-origin' });
  if (!response.ok) {
    const problem = await problemOf(response);
    if (response.status === 401 && typeof window !== 'undefined') {
      // Recarga completa a propósito: `proxy.ts` limpia la sesión y lleva al login con `next`.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    }
    throw new ApiError(problem);
  }
  if (response.status === 204) return undefined as T;
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('json')) return (await response.json()) as T;
  if (type.startsWith('text/')) return (await response.text()) as T;
  return (await response.blob()) as T;
}

export default bffFetch;

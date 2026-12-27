import { unstable_rethrow } from 'next/navigation';
import { ApiError } from '../api/problem';

/** Detalle por id: 404 (o 400/403 por un id inválido o ajeno) → `null` para mostrar `notFound()`. */
export async function loadOrNotFound<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError && [400, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

/** Lectura opcional de otra sección: si falla (sin permiso, caída), `fallback` sin romper la página. */
export async function loadOr<T>(load: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await load();
  } catch (error) {
    unstable_rethrow(error);
    return fallback;
  }
}

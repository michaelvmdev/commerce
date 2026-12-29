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

/**
 * Consulta con filtros que escribe la persona (reportes): un 422 vuelve como mensaje para mostrarlo en la
 * página en lugar de la de error.
 */
export async function loadOrProblem<T>(
  load: () => Promise<T>,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string }> {
  try {
    return { ok: true, value: await load() };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError && error.status === 422) return { ok: false, message: error.message };
    throw error;
  }
}

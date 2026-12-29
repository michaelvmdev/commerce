import { type ProblemDetails } from './api/problem';

/**
 * Resultado de una Server Action para el componente que la llamó. Nunca lleva el Problem Details
 * completo: solo el mensaje para el cliente, el código y los detalles que la pantalla usa.
 */
export type ActionResult<T = null> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly message: string;
      readonly code?: string;
      readonly loginRequired?: boolean;
      readonly details?: Readonly<Record<string, unknown>>;
    };

const FALLBACK: Readonly<Record<number, string>> = {
  400: 'Revisa los datos e intenta de nuevo.',
  401: 'Inicia sesión para continuar.',
  403: 'No tienes acceso a esta acción.',
  404: 'No encontramos lo que buscabas.',
  409: 'Algo cambió mientras tanto. Actualiza la página e intenta de nuevo.',
  429: 'Hiciste muchos intentos. Espera unos minutos e intenta de nuevo.',
  502: 'La tienda no respondió. Intenta de nuevo en unos segundos.',
  503: 'El servicio no está disponible en este momento. Intenta más tarde.',
};

export function ok<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

/** `session: false` para el login, donde un 401 es «credenciales incorrectas» y no una sesión vencida. */
export function failure(
  problem: ProblemDetails,
  { session = true }: { session?: boolean } = {},
): ActionResult<never> {
  const detail =
    typeof problem.detail === 'string' && problem.detail.trim() !== '' ? problem.detail : undefined;
  const details =
    typeof problem.details === 'object' && problem.details !== null
      ? (problem.details as Record<string, unknown>)
      : undefined;
  return {
    ok: false,
    message: detail ?? FALLBACK[problem.status] ?? 'Ocurrió un error. Intenta de nuevo.',
    ...(problem.code === undefined ? {} : { code: problem.code }),
    ...(problem.status === 401 && session ? { loginRequired: true } : {}),
    ...(details === undefined ? {} : { details }),
  };
}

export function invalid(message: string): ActionResult<never> {
  return { ok: false, message };
}

export function loginRequired(message = 'Inicia sesión para continuar.'): ActionResult<never> {
  return { ok: false, message, loginRequired: true };
}

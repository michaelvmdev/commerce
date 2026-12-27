/** Error HTTP de los backends en formato Problem Details (RFC 9457), tal como lo reenvía el BFF. */
export interface ProblemDetails {
  readonly type?: string;
  readonly title?: string;
  readonly status: number;
  readonly detail?: string;
  readonly code?: string;
  readonly [extension: string]: unknown;
}

export class ApiError extends Error {
  constructor(readonly problem: ProblemDetails) {
    super(problem.detail ?? problem.title ?? `Error ${problem.status}`);
    this.name = 'ApiError';
  }

  get status(): number {
    return this.problem.status;
  }

  get code(): string | undefined {
    return this.problem.code;
  }
}

/** Lee el cuerpo de una respuesta fallida; si no es Problem Details arma uno con el estado. */
export async function problemOf(response: Response): Promise<ProblemDetails> {
  const fallback: ProblemDetails = { status: response.status, title: response.statusText || 'Error' };
  const text = await response.text().catch(() => '');
  if (text === '') return fallback;
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      return { ...fallback, ...(body as Record<string, unknown>), status: response.status };
    }
  } catch {
    // Cuerpo no JSON (p. ej. un error del proxy): se usa el estado.
  }
  return fallback;
}

/** Mensaje para mostrar al usuario. */
export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message !== '') return error.message;
  return 'Ocurrió un error inesperado';
}

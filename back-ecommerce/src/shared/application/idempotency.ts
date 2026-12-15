/**
 * Idempotencia de la API (doc 04 §4): el front envía un `Idempotency-Key` (UUID) por intento de
 * confirmación; si la misma clave vuelve con el mismo cuerpo se devuelve la misma respuesta, con
 * otro cuerpo es un error, y mientras la primera se procesa la segunda espera (409).
 */

export type IdempotencyBegin =
  /** Clave nueva (o abandonada/vencida): esta petición la procesa. */
  | { readonly kind: 'started' }
  /** Ya se respondió: devolver lo mismo. */
  | { readonly kind: 'replay'; readonly status: number; readonly body: unknown }
  /** Otra petición con la misma clave se está procesando. */
  | { readonly kind: 'in_progress' }
  /** La clave se usó con otro cuerpo u otra identidad. */
  | { readonly kind: 'mismatch' };

export interface IdempotencyStore {
  begin(input: {
    readonly scope: string;
    readonly key: string;
    readonly requestHash: string;
    readonly now: Date;
    /** Hasta cuándo se considera viva la petición en curso (luego otra puede tomarla). */
    readonly lockedUntil: Date;
    readonly expiresAt: Date;
  }): Promise<IdempotencyBegin>;
  complete(scope: string, key: string, status: number, body: unknown): Promise<void>;
  /** La petición falló: se libera la clave para reintentar (solo se repiten los éxitos). */
  abandon(scope: string, key: string): Promise<void>;
  /** Borra las claves vencidas; devuelve cuántas. */
  purgeExpired(now: Date): Promise<number>;
}

export const IDEMPOTENCY_STORE = Symbol('IdempotencyStore');

/** Las respuestas se repiten durante 24 h. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** Una petición en curso que no termina en 60 s se considera caída. */
export const IDEMPOTENCY_LOCK_MS = 60 * 1000;

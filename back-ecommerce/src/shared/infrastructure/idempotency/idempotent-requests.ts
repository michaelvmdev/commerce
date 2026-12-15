import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type Clock, DomainError } from '@commerce/kernel';

import {
  IDEMPOTENCY_LOCK_MS,
  IDEMPOTENCY_STORE,
  IDEMPOTENCY_TTL_MS,
  type IdempotencyStore,
} from '../../application/idempotency';
import { CLOCK } from '../../application/tokens';
import { DomainErrorException } from '../http/problem-details';

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,120}$/;

/** JSON con las claves ordenadas: el mismo cuerpo da el mismo hash aunque cambie el orden. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, item]) => `${JSON.stringify(k)}:${stableStringify(item)}`).join(',')}}`;
}

export interface IdempotentOutcome<T> {
  /** La respuesta nueva o, si se repite, la guardada (ya serializada a JSON). */
  readonly body: T;
  readonly replayed: boolean;
}

/**
 * Ejecuta una escritura una sola vez por `Idempotency-Key` (doc 04 §4). `fingerprint` debe
 * incluir **quién** pide y el cuerpo: la misma clave de otra persona o con otro cuerpo es un 422.
 * Si la escritura falla, la clave se libera y se puede reintentar con ella.
 */
@Injectable()
export class IdempotentRequests {
  constructor(
    @Inject(IDEMPOTENCY_STORE) private readonly store: IdempotencyStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async run<T>(
    scope: string,
    rawKey: string | undefined,
    fingerprint: unknown,
    status: number,
    execute: () => Promise<T>,
  ): Promise<IdempotentOutcome<T>> {
    const key = rawKey?.trim() ?? '';
    if (!KEY_PATTERN.test(key)) {
      throw new DomainErrorException(
        DomainError.validation(
          'idempotency.key_required',
          'Falta la cabecera Idempotency-Key (un UUID nuevo por cada intento de confirmación)',
        ),
      );
    }
    const now = this.clock.now();
    const begin = await this.store.begin({
      scope,
      key,
      requestHash: createHash('sha256').update(stableStringify(fingerprint)).digest('hex'),
      now,
      lockedUntil: new Date(now.getTime() + IDEMPOTENCY_LOCK_MS),
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
    });
    switch (begin.kind) {
      case 'replay':
        return { body: begin.body as T, replayed: true };
      case 'in_progress':
        throw new DomainErrorException(
          DomainError.conflict('idempotency.in_progress', 'Esta solicitud ya se está procesando'),
        );
      case 'mismatch':
        throw new DomainErrorException(
          DomainError.validation(
            'idempotency.key_reused',
            'Esa Idempotency-Key ya se usó con otra solicitud: genera una nueva',
          ),
        );
      case 'started':
        break;
    }
    let body: T;
    try {
      body = await execute();
    } catch (error) {
      await this.store.abandon(scope, key);
      throw error;
    }
    const stored = JSON.parse(JSON.stringify(body)) as unknown;
    await this.store.complete(scope, key, status, stored);
    return { body, replayed: false };
  }
}

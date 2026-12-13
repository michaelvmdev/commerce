/**
 * Tipos de error de dominio. La capa HTTP los traduce a Problem Details (RFC 9457):
 * validation → 422, not_found → 404, conflict → 409, business_rule → 422, forbidden → 403.
 */
export type DomainErrorKind = 'validation' | 'not_found' | 'conflict' | 'business_rule' | 'forbidden';

export class DomainError extends Error {
  constructor(
    readonly kind: DomainErrorKind,
    /** Código estable para el cliente, p. ej. "ruc.invalid_check_digit". */
    readonly code: string,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'DomainError';
  }

  static validation(code: string, message: string, details?: Record<string, unknown>): DomainError {
    return new DomainError('validation', code, message, details);
  }

  static notFound(code: string, message: string, details?: Record<string, unknown>): DomainError {
    return new DomainError('not_found', code, message, details);
  }

  static conflict(code: string, message: string, details?: Record<string, unknown>): DomainError {
    return new DomainError('conflict', code, message, details);
  }

  static businessRule(code: string, message: string, details?: Record<string, unknown>): DomainError {
    return new DomainError('business_rule', code, message, details);
  }

  static forbidden(code: string, message: string, details?: Record<string, unknown>): DomainError {
    return new DomainError('forbidden', code, message, details);
  }
}

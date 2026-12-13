import { type StaffPendingStep } from '@commerce/contracts';

/** Personal autenticado en la request actual (claims ya verificados del JWT). */
export interface AuthenticatedStaff {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly amr: readonly ('pwd' | 'otp')[];
  readonly pending: readonly StaffPendingStep[];
  readonly permissions: readonly string[];
}

/**
 * Verifica un JWT de acceso del personal. El `iam` del ERP lo emite; aquí se verifica con
 * su JWKS público (`infrastructure/auth/remote-jwks-staff-token.verifier.ts`).
 */
export interface AccessTokenVerifier {
  /** `null` si la firma, la audiencia, el emisor, el vencimiento o los claims no son válidos. */
  verify(token: string): Promise<AuthenticatedStaff | null>;
}

export const ACCESS_TOKEN_VERIFIER = Symbol('AccessTokenVerifier');

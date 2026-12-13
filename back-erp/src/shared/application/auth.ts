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

/** Verifica un JWT de acceso del personal. En el ERP lo implementa `iam` con sus claves. */
export interface AccessTokenVerifier {
  /** `null` si la firma, la audiencia, el emisor, el vencimiento o los claims no son válidos. */
  verify(token: string): Promise<AuthenticatedStaff | null>;
}

export const ACCESS_TOKEN_VERIFIER = Symbol('AccessTokenVerifier');

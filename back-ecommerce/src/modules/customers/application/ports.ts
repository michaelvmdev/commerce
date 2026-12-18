import { type LockoutPolicy } from '../domain/customer';

/** Hash de contraseñas (adaptador: argon2id, mismos parámetros que el `iam` del ERP). */
export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  /**
   * Compara en tiempo constante. Con `hash = null` (cliente inexistente) hace igual el
   * trabajo de verificación y devuelve `false`: no revela qué correos existen.
   */
  verify(hash: string | null, plain: string): Promise<boolean>;
}

/** Tokens opacos (refresh y enlaces por correo) y su hash, lo único que se guarda. */
export interface SecureRandom {
  opaqueToken(): { token: string; hash: string };
  hash(token: string): string;
}

export interface CustomerAccessTokenPayload {
  readonly customerId: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

/** Firma del JWT de acceso del cliente (adaptador: HS256 con `CUSTOMER_TOKEN_SECRET`). */
export interface CustomerTokenIssuer {
  issue(payload: CustomerAccessTokenPayload): Promise<{ token: string; expiresAt: Date }>;
}

export interface CustomerAuthSettings {
  readonly refreshTokenTtlMs: number;
  readonly emailVerificationTtlMs: number;
  readonly passwordResetTtlMs: number;
  /** Espera mínima entre dos correos del mismo tipo al mismo cliente. */
  readonly emailCooldownMs: number;
  readonly lockout: LockoutPolicy;
  /** Base de los enlaces de los correos (la tienda, no esta API). */
  readonly storefrontUrl: string;
}

export const PASSWORD_HASHER = Symbol('CustomerPasswordHasher');
export const SECURE_RANDOM = Symbol('CustomerSecureRandom');
export const CUSTOMER_TOKEN_ISSUER = Symbol('CustomerTokenIssuer');
export const CUSTOMER_AUTH_SETTINGS = Symbol('CustomerAuthSettings');

/**
 * Pedidos hechos como invitado con el correo de una cuenta (doc 08 §1): se vinculan a la cuenta
 * cuando el correo está verificado. Solo toma los que aún no tienen cliente; devuelve cuántos.
 */
export interface GuestOrderLinker {
  link(customerId: string, email: string, at: Date): Promise<number>;
}

export const GUEST_ORDER_LINKER = Symbol('GuestOrderLinker');

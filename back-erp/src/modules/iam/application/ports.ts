import { type LockoutPolicy, type PendingStep } from '../domain/staff-user';

/** Hash de contraseñas (adaptador: argon2id). */
export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  /**
   * Compara en tiempo constante. Con `hash = null` (usuario inexistente) hace igual el
   * trabajo de verificación y devuelve `false`: no revela qué correos existen.
   */
  verify(hash: string | null, plain: string): Promise<boolean>;
}

export interface AccessTokenPayload {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly amr: readonly ('pwd' | 'otp')[];
  readonly pending: readonly PendingStep[];
  readonly permissions: readonly string[];
}

/** Firma del JWT de acceso (adaptador: ES256 con claves rotables publicadas como JWKS). */
export interface AccessTokenIssuer {
  issue(payload: AccessTokenPayload): Promise<{ token: string; expiresAt: Date }>;
}

/** TOTP (RFC 6238). El secreto viaja cifrado: el dominio y la BD nunca lo ven en claro. */
export interface TotpService {
  createEnrollment(accountName: string): Promise<{
    encryptedSecret: string;
    /** Base32, para ingresarlo a mano en la app autenticadora. */
    secret: string;
    /** `otpauth://totp/...` para el código QR. */
    otpauthUri: string;
  }>;
  verify(encryptedSecret: string, code: string, at: Date): Promise<boolean>;
}

/** Valores aleatorios criptográficamente seguros. */
export interface SecureRandom {
  /** Token opaco para el refresh y su hash (lo único que se guarda). */
  refreshToken(): { token: string; hash: string };
  hashRefreshToken(token: string): string;
  /** Contraseña temporal para el alta (se muestra una sola vez). */
  temporaryPassword(): string;
}

export interface IamSettings {
  readonly refreshTokenTtlMs: number;
  readonly lockout: LockoutPolicy;
}

export const PASSWORD_HASHER = Symbol('PasswordHasher');
export const ACCESS_TOKEN_ISSUER = Symbol('AccessTokenIssuer');
export const TOTP_SERVICE = Symbol('TotpService');
export const SECURE_RANDOM = Symbol('SecureRandom');
export const IAM_SETTINGS = Symbol('IamSettings');

import { type EmailAddress } from './email-address';
import { type Role } from './permissions';
import { type RefreshToken, type RefreshTokenRevocationReason } from './refresh-token';
import { type StaffUser } from './staff-user';

export interface StaffUserRepository {
  findById(id: string): Promise<StaffUser | null>;
  findByEmail(email: EmailAddress): Promise<StaffUser | null>;
  count(): Promise<number>;
  /** Inserta o actualiza con concurrencia optimista (lanza `ConcurrencyConflictError` del kernel). */
  save(user: StaffUser): Promise<void>;
}

export interface RoleRepository {
  /** Roles existentes entre los códigos pedidos, con sus permisos. */
  findByCodes(codes: readonly string[]): Promise<Role[]>;
}

export interface RefreshTokenRepository {
  findByHash(tokenHash: string): Promise<RefreshToken | null>;
  save(token: RefreshToken): Promise<void>;
  /**
   * Guarda la rotación de forma atómica: revoca `rotated` SOLO si seguía vigente e inserta
   * `issued`. Devuelve `false` si otro request ya lo había rotado (carrera = reutilización).
   */
  saveRotation(rotated: RefreshToken, issued: RefreshToken): Promise<boolean>;
  revokeFamily(familyId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void>;
  revokeAllForUser(userId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void>;
}

/** Registro de intentos de inicio de sesión (auditoría y detección de ataques). */
export interface LoginAttemptLog {
  record(attempt: {
    email: string;
    userId: string | null;
    succeeded: boolean;
    reason: string | null;
    ip: string | null;
    userAgent: string | null;
    at: Date;
  }): Promise<void>;
}

export const STAFF_USER_REPOSITORY = Symbol('StaffUserRepository');
export const ROLE_REPOSITORY = Symbol('RoleRepository');
export const REFRESH_TOKEN_REPOSITORY = Symbol('RefreshTokenRepository');
export const LOGIN_ATTEMPT_LOG = Symbol('LoginAttemptLog');

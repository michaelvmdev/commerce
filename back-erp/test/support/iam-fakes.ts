import { FixedClock, type IdGenerator } from '@commerce/kernel';
import {
  ChangePasswordHandler,
  ConfirmTotpEnrollmentHandler,
  GetCurrentUserHandler,
  StartTotpEnrollmentHandler,
} from '../../src/modules/iam/application/account';
import {
  LoginHandler,
  LogoutHandler,
  RefreshSessionHandler,
} from '../../src/modules/iam/application/authentication';
import {
  type AccessTokenIssuer,
  type AccessTokenPayload,
  type IamSettings,
  type PasswordHasher,
  type SecureRandom,
  type TotpService,
} from '../../src/modules/iam/application/ports';
import { SessionService } from '../../src/modules/iam/application/session.service';
import {
  AssignRolesHandler,
  BootstrapAdminHandler,
  CreateStaffUserHandler,
  ReactivateStaffUserHandler,
  ResetStaffPasswordHandler,
  SuspendStaffUserHandler,
} from '../../src/modules/iam/application/user-administration';
import { type EmailAddress } from '../../src/modules/iam/domain/email-address';
import { type Role } from '../../src/modules/iam/domain/permissions';
import { RefreshToken, type RefreshTokenRevocationReason } from '../../src/modules/iam/domain/refresh-token';
import {
  type LoginAttemptLog,
  type RefreshTokenRepository,
  type RoleRepository,
  type StaffUserRepository,
} from '../../src/modules/iam/domain/repositories';
import { StaffUser } from '../../src/modules/iam/domain/staff-user';

/** Dobles en memoria de los puertos de `iam` para probar casos de uso sin BD ni criptografía. */

export class InMemoryStaffUsers implements StaffUserRepository {
  readonly rows = new Map<string, ReturnType<StaffUser['snapshot']>>();

  async findById(id: string): Promise<StaffUser | null> {
    const row = this.rows.get(id);
    return row ? StaffUser.restore(id, row) : null;
  }
  async findByEmail(email: EmailAddress): Promise<StaffUser | null> {
    for (const [id, row] of this.rows) if (row.email.equals(email)) return StaffUser.restore(id, row);
    return null;
  }
  async count(): Promise<number> {
    return this.rows.size;
  }
  async save(user: StaffUser): Promise<void> {
    this.rows.set(user.id, user.snapshot());
  }
}

export class InMemoryRoles implements RoleRepository {
  constructor(
    readonly roles: Role[] = [
      { code: 'admin', name: 'Administrador', permissions: ['erp:users.manage', 'erp:settings.manage'] },
      { code: 'sales', name: 'Ventas', permissions: ['erp:sales.read', 'erp:products.read'] },
      { code: 'billing', name: 'Facturación', permissions: ['erp:billing.read', 'erp:sales.read'] },
    ],
  ) {}
  async findByCodes(codes: readonly string[]): Promise<Role[]> {
    return this.roles.filter((role) => codes.includes(role.code));
  }
}

export class InMemoryRefreshTokens implements RefreshTokenRepository {
  readonly rows = new Map<string, ReturnType<RefreshToken['snapshot']>>();
  /** Simula que otro request rotó el token entre la lectura y el guardado. */
  failNextRotation = false;

  async findByHash(tokenHash: string): Promise<RefreshToken | null> {
    for (const [id, row] of this.rows) if (row.tokenHash === tokenHash) return RefreshToken.restore(id, row);
    return null;
  }
  async save(token: RefreshToken): Promise<void> {
    this.rows.set(token.id, token.snapshot());
  }
  async saveRotation(rotated: RefreshToken, issued: RefreshToken): Promise<boolean> {
    if (this.failNextRotation || this.rows.get(rotated.id)?.revokedAt !== null) {
      this.failNextRotation = false;
      return false;
    }
    await this.save(rotated);
    await this.save(issued);
    return true;
  }
  async revokeFamily(familyId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void> {
    this.revokeWhere((row) => row.familyId === familyId, reason, now);
  }
  async revokeAllForUser(userId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void> {
    this.revokeWhere((row) => row.userId === userId, reason, now);
  }
  active(): ReturnType<RefreshToken['snapshot']>[] {
    return [...this.rows.values()].filter((row) => row.revokedAt === null);
  }
  private revokeWhere(
    match: (row: ReturnType<RefreshToken['snapshot']>) => boolean,
    reason: RefreshTokenRevocationReason,
    now: Date,
  ): void {
    for (const [id, row] of this.rows) {
      if (match(row) && row.revokedAt === null)
        this.rows.set(id, { ...row, revokedAt: now, revokedReason: reason });
    }
  }
}

export class InMemoryLoginAttempts implements LoginAttemptLog {
  readonly attempts: Parameters<LoginAttemptLog['record']>[0][] = [];
  async record(attempt: Parameters<LoginAttemptLog['record']>[0]): Promise<void> {
    this.attempts.push(attempt);
  }
  get reasons(): (string | null)[] {
    return this.attempts.map((a) => a.reason);
  }
}

/** "Hash" legible: `hashed:<contraseña>`. Cuenta las verificaciones contra usuario inexistente. */
export class FakePasswordHasher implements PasswordHasher {
  dummyVerifications = 0;
  async hash(plain: string): Promise<string> {
    return `hashed:${plain}`;
  }
  async verify(hash: string | null, plain: string): Promise<boolean> {
    if (hash === null) {
      this.dummyVerifications++;
      return false;
    }
    return hash === `hashed:${plain}`;
  }
}

export const VALID_TOTP_CODE = '123456';

export class FakeTotpService implements TotpService {
  private enrollments = 0;
  async createEnrollment(accountName: string) {
    const secret = `SECRET${++this.enrollments}`;
    return {
      encryptedSecret: `enc:${secret}`,
      secret,
      otpauthUri: `otpauth://totp/ERP:${accountName}?secret=${secret}`,
    };
  }
  async verify(encryptedSecret: string, code: string): Promise<boolean> {
    return encryptedSecret.startsWith('enc:') && code === VALID_TOTP_CODE;
  }
}

export class FakeSecureRandom implements SecureRandom {
  private counter = 0;
  refreshToken(): { token: string; hash: string } {
    const token = `refresh-${++this.counter}`;
    return { token, hash: this.hashRefreshToken(token) };
  }
  hashRefreshToken(token: string): string {
    return `sha256(${token})`;
  }
  temporaryPassword(): string {
    return 'temporal-Xy7#kP2q';
  }
}

export class FakeAccessTokenIssuer implements AccessTokenIssuer {
  last: AccessTokenPayload | null = null;
  constructor(private readonly clock: FixedClock) {}
  async issue(payload: AccessTokenPayload): Promise<{ token: string; expiresAt: Date }> {
    this.last = payload;
    return { token: `jwt-for-${payload.userId}`, expiresAt: new Date(this.clock.now().getTime() + 900_000) };
  }
}

export class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    return `0193a1b2-c3d4-7e5f-8a6b-${String(++this.n).padStart(12, '0')}`;
  }
}

export const IAM_TEST_SETTINGS: IamSettings = {
  refreshTokenTtlMs: 7 * 24 * 3_600_000,
  lockout: { maxFailedAttempts: 3, lockDurationMs: 60_000 },
};

/** Todos los casos de uso de `iam` cableados con dobles en memoria. */
export function createIamTestbed(now = new Date('2026-12-13T15:00:00Z')) {
  const clock = new FixedClock(now);
  const ids = new SequentialIds();
  const users = new InMemoryStaffUsers();
  const roles = new InMemoryRoles();
  const refreshTokens = new InMemoryRefreshTokens();
  const attempts = new InMemoryLoginAttempts();
  const hasher = new FakePasswordHasher();
  const totp = new FakeTotpService();
  const random = new FakeSecureRandom();
  const issuer = new FakeAccessTokenIssuer(clock);
  const settings = IAM_TEST_SETTINGS;
  const sessions = new SessionService(roles, refreshTokens, issuer, random, settings, ids, clock);

  return {
    clock,
    users,
    roles,
    refreshTokens,
    attempts,
    hasher,
    totp,
    random,
    issuer,
    login: new LoginHandler(users, attempts, hasher, totp, settings, clock, sessions),
    refresh: new RefreshSessionHandler(users, refreshTokens, random, clock, sessions),
    logout: new LogoutHandler(refreshTokens, random, clock),
    changePassword: new ChangePasswordHandler(users, refreshTokens, hasher, clock, sessions),
    startTotp: new StartTotpEnrollmentHandler(users, totp),
    confirmTotp: new ConfirmTotpEnrollmentHandler(users, totp, clock),
    currentUser: new GetCurrentUserHandler(users, roles),
    createUser: new CreateStaffUserHandler(users, roles, hasher, random, ids, clock),
    bootstrapAdmin: new BootstrapAdminHandler(users, roles, hasher, random, ids, clock),
    assignRoles: new AssignRolesHandler(users, roles, refreshTokens, clock),
    suspendUser: new SuspendStaffUserHandler(users, refreshTokens, clock),
    reactivateUser: new ReactivateStaffUserHandler(users),
    resetPassword: new ResetStaffPasswordHandler(users, refreshTokens, hasher, random, clock),
  };
}

export type IamTestbed = ReturnType<typeof createIamTestbed>;

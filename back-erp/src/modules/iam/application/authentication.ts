import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { CLOCK } from '../../../shared/application/tokens';
import { EmailAddress } from '../domain/email-address';
import { type ClientContext } from '../domain/refresh-token';
import {
  LOGIN_ATTEMPT_LOG,
  type LoginAttemptLog,
  REFRESH_TOKEN_REPOSITORY,
  type RefreshTokenRepository,
  STAFF_USER_REPOSITORY,
  type StaffUserRepository,
} from '../domain/repositories';
import { type StaffUser } from '../domain/staff-user';
import {
  IAM_SETTINGS,
  type IamSettings,
  PASSWORD_HASHER,
  type PasswordHasher,
  SECURE_RANDOM,
  type SecureRandom,
  TOTP_SERVICE,
  type TotpService,
} from './ports';
import { SessionService, type SessionTokens } from './session.service';

const invalidCredentials = () =>
  DomainError.unauthorized('iam.invalid_credentials', 'Correo o contraseña incorrectos');

// ─── Login ──────────────────────────────────────────────────────────────────────

export class LoginCommand {
  constructor(
    readonly email: string,
    readonly password: string,
    /** Código de la app autenticadora; obligatorio si el usuario tiene 2FA activo. */
    readonly totpCode: string | undefined,
    readonly client: ClientContext,
  ) {}
}

/**
 * Inicio de sesión del personal: contraseña (+ TOTP si está activo), bloqueo tras
 * intentos fallidos y registro de cada intento. Nunca revela si el correo existe.
 */
@CommandHandler(LoginCommand)
export class LoginHandler implements ICommandHandler<LoginCommand, Result<SessionTokens, DomainError>> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(LOGIN_ATTEMPT_LOG) private readonly attempts: LoginAttemptLog,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(TOTP_SERVICE) private readonly totp: TotpService,
    @Inject(IAM_SETTINGS) private readonly settings: IamSettings,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: SessionService,
  ) {}

  async execute(cmd: LoginCommand): Promise<Result<SessionTokens, DomainError>> {
    const now = this.clock.now();
    const email = EmailAddress.create(cmd.email);
    const user = email.ok ? await this.users.findByEmail(email.value) : null;
    const log = (succeeded: boolean, reason: string | null) =>
      this.attempts.record({
        email: email.ok ? email.value.value : cmd.email.slice(0, 254),
        userId: user?.id ?? null,
        succeeded,
        reason,
        ip: cmd.client.ip,
        userAgent: cmd.client.userAgent,
        at: now,
      });

    if (user === null) {
      await this.hasher.verify(null, cmd.password); // mismo costo que con un usuario real
      await log(false, 'unknown_email');
      return err(invalidCredentials());
    }

    const allowed = user.ensureCanAuthenticate(now);
    if (!allowed.ok) {
      await log(false, allowed.error.code);
      return allowed;
    }

    if (!(await this.hasher.verify(user.passwordHash, cmd.password))) {
      return this.fail(user, now, log, 'invalid_password', invalidCredentials());
    }

    if (user.isTotpEnabled) {
      if (cmd.totpCode === undefined || cmd.totpCode === '') {
        // La contraseña era correcta: pedir el segundo factor no cuenta como fallo.
        await log(false, 'totp_required');
        return err(
          DomainError.unauthorized('iam.totp_required', 'Ingresa el código de tu app autenticadora'),
        );
      }
      if (!(await this.totp.verify(user.totpSecretEncrypted!, cmd.totpCode, now))) {
        return this.fail(
          user,
          now,
          log,
          'invalid_totp',
          DomainError.unauthorized('iam.invalid_totp', 'El código de verificación no es válido'),
        );
      }
    }

    user.registerSuccessfulLogin(now);
    await this.users.save(user);
    await log(true, null);
    return ok(await this.sessions.open(user, cmd.client));
  }

  private async fail(
    user: StaffUser,
    now: Date,
    log: (succeeded: boolean, reason: string) => Promise<void>,
    reason: string,
    error: DomainError,
  ): Promise<Result<SessionTokens, DomainError>> {
    user.registerFailedLogin(now, this.settings.lockout);
    await this.users.save(user);
    await log(false, reason);
    return err(error);
  }
}

// ─── Refresh ────────────────────────────────────────────────────────────────────

export class RefreshSessionCommand {
  constructor(
    readonly refreshToken: string,
    readonly client: ClientContext,
  ) {}
}

/**
 * Rota el refresh token. Si llega uno ya rotado (o dos requests lo usan a la vez),
 * asume robo y revoca toda la familia: el atacante y el usuario deben volver a entrar.
 */
@CommandHandler(RefreshSessionCommand)
export class RefreshSessionHandler implements ICommandHandler<
  RefreshSessionCommand,
  Result<SessionTokens, DomainError>
> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: SessionService,
  ) {}

  async execute(cmd: RefreshSessionCommand): Promise<Result<SessionTokens, DomainError>> {
    const now = this.clock.now();
    const current = await this.refreshTokens.findByHash(this.random.hashRefreshToken(cmd.refreshToken));
    if (current === null) return err(invalidRefreshToken());

    if (current.isRevoked) {
      if (current.revokedReason === 'rotated') return this.reuseDetected(current.familyId, now);
      return err(invalidRefreshToken());
    }
    if (current.isExpired(now)) {
      return err(
        DomainError.unauthorized('iam.refresh_token_expired', 'La sesión expiró; inicia sesión otra vez'),
      );
    }

    const user = await this.users.findById(current.userId);
    const allowed = user === null ? err(invalidRefreshToken()) : user.ensureCanAuthenticate(now);
    if (!allowed.ok) {
      await this.refreshTokens.revokeFamily(current.familyId, 'account_disabled', now);
      return allowed;
    }

    const session = await this.sessions.rotate(user!, current, cmd.client);
    return session === null ? this.reuseDetected(current.familyId, now) : ok(session);
  }

  private async reuseDetected(familyId: string, now: Date): Promise<Result<SessionTokens, DomainError>> {
    await this.refreshTokens.revokeFamily(familyId, 'reuse_detected', now);
    return err(
      DomainError.unauthorized(
        'iam.refresh_token_reused',
        'Se detectó un uso indebido de la sesión; por seguridad, inicia sesión otra vez',
      ),
    );
  }
}

function invalidRefreshToken(): DomainError {
  return DomainError.unauthorized(
    'iam.invalid_refresh_token',
    'La sesión no es válida; inicia sesión otra vez',
  );
}

// ─── Logout ─────────────────────────────────────────────────────────────────────

export class LogoutCommand {
  constructor(readonly refreshToken: string | undefined) {}
}

/** Cierra la sesión (toda la familia del refresh token). Idempotente. */
@CommandHandler(LogoutCommand)
export class LogoutHandler implements ICommandHandler<LogoutCommand, void> {
  constructor(
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: LogoutCommand): Promise<void> {
    if (cmd.refreshToken === undefined) return;
    const token = await this.refreshTokens.findByHash(this.random.hashRefreshToken(cmd.refreshToken));
    if (token !== null && !token.isRevoked) {
      await this.refreshTokens.revokeFamily(token.familyId, 'logout', this.clock.now());
    }
  }
}

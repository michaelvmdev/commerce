import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { CLOCK } from '../../../shared/application/tokens';
import { checkPasswordStrength } from '../domain/password-policy';
import { mergePermissions } from '../domain/permissions';
import { type ClientContext } from '../domain/refresh-token';
import {
  REFRESH_TOKEN_REPOSITORY,
  ROLE_REPOSITORY,
  type RefreshTokenRepository,
  type RoleRepository,
  STAFF_USER_REPOSITORY,
  type StaffUserRepository,
} from '../domain/repositories';
import { type PendingStep, type StaffUser, type StaffUserStatus } from '../domain/staff-user';
import { PASSWORD_HASHER, type PasswordHasher, TOTP_SERVICE, type TotpService } from './ports';
import { SessionService, type SessionTokens } from './session.service';

async function loadUser(users: StaffUserRepository, id: string): Promise<Result<StaffUser, DomainError>> {
  const user = await users.findById(id);
  return user === null ? err(DomainError.notFound('iam.user_not_found', 'El usuario no existe')) : ok(user);
}

// ─── Perfil ─────────────────────────────────────────────────────────────────────

export interface CurrentUserView {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly status: StaffUserStatus;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly totpEnabled: boolean;
  readonly pending: readonly PendingStep[];
}

export class GetCurrentUserQuery {
  constructor(readonly userId: string) {}
}

@QueryHandler(GetCurrentUserQuery)
export class GetCurrentUserHandler implements IQueryHandler<
  GetCurrentUserQuery,
  Result<CurrentUserView, DomainError>
> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
  ) {}

  async execute({ userId }: GetCurrentUserQuery): Promise<Result<CurrentUserView, DomainError>> {
    const found = await loadUser(this.users, userId);
    if (!found.ok) return found;
    const user = found.value;
    return ok({
      id: user.id,
      email: user.email.value,
      fullName: user.fullName,
      status: user.status,
      roles: user.roleCodes,
      permissions: mergePermissions(await this.roles.findByCodes(user.roleCodes)),
      totpEnabled: user.isTotpEnabled,
      pending: user.pendingSteps,
    });
  }
}

// ─── Cambio de contraseña ───────────────────────────────────────────────────────

export class ChangePasswordCommand {
  constructor(
    readonly userId: string,
    readonly currentPassword: string,
    readonly newPassword: string,
    readonly client: ClientContext,
  ) {}
}

/**
 * Cambia la contraseña (también la temporal del alta). Cierra TODAS las sesiones del
 * usuario y abre una nueva para quien hizo el cambio.
 */
@CommandHandler(ChangePasswordCommand)
export class ChangePasswordHandler implements ICommandHandler<
  ChangePasswordCommand,
  Result<SessionTokens, DomainError>
> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: SessionService,
  ) {}

  async execute(cmd: ChangePasswordCommand): Promise<Result<SessionTokens, DomainError>> {
    const found = await loadUser(this.users, cmd.userId);
    if (!found.ok) return found;
    const user = found.value;

    if (!(await this.hasher.verify(user.passwordHash, cmd.currentPassword))) {
      return err(DomainError.validation('iam.wrong_current_password', 'La contraseña actual no es correcta'));
    }
    if (cmd.newPassword === cmd.currentPassword) {
      return err(
        DomainError.validation('iam.password_reused', 'La nueva contraseña debe ser distinta de la actual'),
      );
    }
    const strength = checkPasswordStrength(cmd.newPassword, {
      personalWords: [user.email.localPart, ...user.fullName.split(' ')],
    });
    if (!strength.ok) return strength;

    user.changePassword(await this.hasher.hash(cmd.newPassword));
    await this.users.save(user);
    await this.refreshTokens.revokeAllForUser(user.id, 'password_changed', this.clock.now());
    return ok(await this.sessions.open(user, cmd.client));
  }
}

// ─── 2FA (TOTP) ─────────────────────────────────────────────────────────────────

export interface TotpEnrollment {
  readonly secret: string;
  readonly otpauthUri: string;
}

export class StartTotpEnrollmentCommand {
  constructor(readonly userId: string) {}
}

/** Genera un secreto nuevo (pendiente hasta confirmarlo con un código válido). */
@CommandHandler(StartTotpEnrollmentCommand)
export class StartTotpEnrollmentHandler implements ICommandHandler<
  StartTotpEnrollmentCommand,
  Result<TotpEnrollment, DomainError>
> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(TOTP_SERVICE) private readonly totp: TotpService,
  ) {}

  async execute({ userId }: StartTotpEnrollmentCommand): Promise<Result<TotpEnrollment, DomainError>> {
    const found = await loadUser(this.users, userId);
    if (!found.ok) return found;
    const user = found.value;

    const enrollment = await this.totp.createEnrollment(user.email.value);
    const started = user.startTotpEnrollment(enrollment.encryptedSecret);
    if (!started.ok) return started;
    await this.users.save(user);
    return ok({ secret: enrollment.secret, otpauthUri: enrollment.otpauthUri });
  }
}

export class ConfirmTotpEnrollmentCommand {
  constructor(
    readonly userId: string,
    readonly code: string,
  ) {}
}

/** Activa 2FA si el código corresponde al secreto pendiente. */
@CommandHandler(ConfirmTotpEnrollmentCommand)
export class ConfirmTotpEnrollmentHandler implements ICommandHandler<
  ConfirmTotpEnrollmentCommand,
  Result<void, DomainError>
> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(TOTP_SERVICE) private readonly totp: TotpService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ConfirmTotpEnrollmentCommand): Promise<Result<void, DomainError>> {
    const found = await loadUser(this.users, cmd.userId);
    if (!found.ok) return found;
    const user = found.value;
    const now = this.clock.now();

    const secret = user.totpSecretEncrypted;
    if (secret !== null && !user.isTotpEnabled && !(await this.totp.verify(secret, cmd.code, now))) {
      return err(DomainError.validation('iam.invalid_totp', 'El código de verificación no es válido'));
    }
    const confirmed = user.confirmTotpEnrollment(now);
    if (!confirmed.ok) return confirmed;
    await this.users.save(user);
    return ok(undefined);
  }
}

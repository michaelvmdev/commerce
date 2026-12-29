import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { EmailAddress } from '../domain/email-address';
import { ADMIN_ROLE } from '../domain/permissions';
import {
  REFRESH_TOKEN_REPOSITORY,
  ROLE_REPOSITORY,
  type RefreshTokenRepository,
  type RoleRepository,
  STAFF_USER_REPOSITORY,
  type StaffUserRepository,
} from '../domain/repositories';
import { StaffUser } from '../domain/staff-user';
import { PASSWORD_HASHER, type PasswordHasher, SECURE_RANDOM, type SecureRandom } from './ports';

/** Resultado del alta: la contraseña temporal se muestra UNA sola vez. */
export interface CreatedStaffUser {
  readonly id: string;
  readonly email: string;
  readonly temporaryPassword: string;
}

async function ensureRolesExist(
  repository: RoleRepository,
  codes: readonly string[],
): Promise<Result<void, DomainError>> {
  const found = new Set((await repository.findByCodes(codes)).map((role) => role.code));
  const unknown = codes.filter((code) => !found.has(code));
  return unknown.length === 0
    ? ok(undefined)
    : err(DomainError.validation('iam.unknown_role', 'Hay roles que no existen', { roles: unknown }));
}

/** Lógica común al alta normal y al primer administrador. */
abstract class StaffUserCreation {
  constructor(
    protected readonly users: StaffUserRepository,
    protected readonly roles: RoleRepository,
    protected readonly hasher: PasswordHasher,
    protected readonly random: SecureRandom,
    protected readonly ids: IdGenerator,
    protected readonly clock: Clock,
  ) {}

  protected async create(input: {
    email: string;
    fullName: string;
    roleCodes: readonly string[];
    createdBy: string | null;
  }): Promise<Result<CreatedStaffUser, DomainError>> {
    const email = EmailAddress.create(input.email);
    if (!email.ok) return email;
    if ((await this.users.findByEmail(email.value)) !== null) {
      return err(DomainError.conflict('iam.email_taken', 'Ya existe un usuario con ese correo'));
    }
    const roles = await ensureRolesExist(this.roles, input.roleCodes);
    if (!roles.ok) return roles;

    const temporaryPassword = this.random.temporaryPassword();
    const user = StaffUser.create({
      id: this.ids.next(),
      email: email.value,
      fullName: input.fullName,
      temporaryPasswordHash: await this.hasher.hash(temporaryPassword),
      roleCodes: input.roleCodes,
      createdBy: input.createdBy,
      now: this.clock.now(),
    });
    if (!user.ok) return user;
    await this.users.save(user.value);
    return ok({ id: user.value.id, email: email.value.value, temporaryPassword });
  }
}

// ─── Alta de usuario ────────────────────────────────────────────────────────────

export class CreateStaffUserCommand {
  constructor(
    /** Administrador que da el alta (auditoría). */
    readonly actorId: string,
    readonly email: string,
    readonly fullName: string,
    readonly roleCodes: readonly string[],
  ) {}
}

@CommandHandler(CreateStaffUserCommand)
export class CreateStaffUserHandler
  extends StaffUserCreation
  implements ICommandHandler<CreateStaffUserCommand, Result<CreatedStaffUser, DomainError>>
{
  constructor(
    @Inject(STAFF_USER_REPOSITORY) users: StaffUserRepository,
    @Inject(ROLE_REPOSITORY) roles: RoleRepository,
    @Inject(PASSWORD_HASHER) hasher: PasswordHasher,
    @Inject(SECURE_RANDOM) random: SecureRandom,
    @Inject(ID_GENERATOR) ids: IdGenerator,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(users, roles, hasher, random, ids, clock);
  }

  execute(cmd: CreateStaffUserCommand): Promise<Result<CreatedStaffUser, DomainError>> {
    return this.create({ ...cmd, createdBy: cmd.actorId });
  }
}

// ─── Primer administrador ───────────────────────────────────────────────────────

export class BootstrapAdminCommand {
  constructor(
    readonly email: string,
    readonly fullName: string,
  ) {}
}

/** Crea el primer `admin` (comando `pnpm iam:bootstrap-admin`). Solo si no hay usuarios. */
@CommandHandler(BootstrapAdminCommand)
export class BootstrapAdminHandler
  extends StaffUserCreation
  implements ICommandHandler<BootstrapAdminCommand, Result<CreatedStaffUser, DomainError>>
{
  constructor(
    @Inject(STAFF_USER_REPOSITORY) users: StaffUserRepository,
    @Inject(ROLE_REPOSITORY) roles: RoleRepository,
    @Inject(PASSWORD_HASHER) hasher: PasswordHasher,
    @Inject(SECURE_RANDOM) random: SecureRandom,
    @Inject(ID_GENERATOR) ids: IdGenerator,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(users, roles, hasher, random, ids, clock);
  }

  async execute(cmd: BootstrapAdminCommand): Promise<Result<CreatedStaffUser, DomainError>> {
    if ((await this.users.count()) > 0) {
      return err(
        DomainError.conflict(
          'iam.already_bootstrapped',
          'Ya existen usuarios; crea los demás desde el backoffice',
        ),
      );
    }
    return this.create({
      email: cmd.email,
      fullName: cmd.fullName,
      roleCodes: [ADMIN_ROLE],
      createdBy: null,
    });
  }
}

// ─── Roles ──────────────────────────────────────────────────────────────────────

export class AssignRolesCommand {
  constructor(
    readonly actorId: string,
    readonly userId: string,
    readonly roleCodes: readonly string[],
  ) {}
}

/**
 * Reemplaza los roles de un usuario. Cierra sus sesiones para que los nuevos permisos
 * apliquen de inmediato (el JWT vigente caduca en minutos).
 */
@CommandHandler(AssignRolesCommand)
export class AssignRolesHandler implements ICommandHandler<AssignRolesCommand, Result<void, DomainError>> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: AssignRolesCommand): Promise<Result<void, DomainError>> {
    const user = await this.users.findById(cmd.userId);
    if (user === null) return err(DomainError.notFound('iam.user_not_found', 'El usuario no existe'));
    const roles = await ensureRolesExist(this.roles, cmd.roleCodes);
    if (!roles.ok) return roles;
    const assigned = user.assignRoles(cmd.roleCodes, cmd.actorId);
    if (!assigned.ok) return assigned;
    await this.users.save(user);
    await this.refreshTokens.revokeAllForUser(user.id, 'roles_changed', this.clock.now());
    return ok(undefined);
  }
}

// ─── Suspender, reactivar y restablecer la contraseña ───────────────────────────

export class SuspendStaffUserCommand {
  constructor(
    readonly actorId: string,
    readonly userId: string,
  ) {}
}

/** Suspende la cuenta y cierra sus sesiones (el JWT vigente caduca en minutos). */
@CommandHandler(SuspendStaffUserCommand)
export class SuspendStaffUserHandler implements ICommandHandler<
  SuspendStaffUserCommand,
  Result<void, DomainError>
> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: SuspendStaffUserCommand): Promise<Result<void, DomainError>> {
    const user = await this.users.findById(cmd.userId);
    if (user === null) return err(DomainError.notFound('iam.user_not_found', 'El usuario no existe'));
    const suspended = user.suspend(cmd.actorId);
    if (!suspended.ok) return suspended;
    await this.users.save(user);
    await this.refreshTokens.revokeAllForUser(user.id, 'account_disabled', this.clock.now());
    return ok(undefined);
  }
}

export class ReactivateStaffUserCommand {
  constructor(
    readonly actorId: string,
    readonly userId: string,
  ) {}
}

@CommandHandler(ReactivateStaffUserCommand)
export class ReactivateStaffUserHandler implements ICommandHandler<
  ReactivateStaffUserCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository) {}

  async execute(cmd: ReactivateStaffUserCommand): Promise<Result<void, DomainError>> {
    const user = await this.users.findById(cmd.userId);
    if (user === null) return err(DomainError.notFound('iam.user_not_found', 'El usuario no existe'));
    const reactivated = user.reactivate(cmd.actorId);
    if (!reactivated.ok) return reactivated;
    await this.users.save(user);
    return ok(undefined);
  }
}

export class ResetStaffPasswordCommand {
  constructor(
    readonly actorId: string,
    readonly userId: string,
  ) {}
}

/** Resultado del restablecimiento: la contraseña temporal se muestra UNA sola vez. */
export interface ResetStaffPassword {
  readonly temporaryPassword: string;
}

/** Nueva contraseña temporal; cierra sus sesiones y quita el bloqueo por intentos. */
@CommandHandler(ResetStaffPasswordCommand)
export class ResetStaffPasswordHandler implements ICommandHandler<
  ResetStaffPasswordCommand,
  Result<ResetStaffPassword, DomainError>
> {
  constructor(
    @Inject(STAFF_USER_REPOSITORY) private readonly users: StaffUserRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ResetStaffPasswordCommand): Promise<Result<ResetStaffPassword, DomainError>> {
    const user = await this.users.findById(cmd.userId);
    if (user === null) return err(DomainError.notFound('iam.user_not_found', 'El usuario no existe'));
    const temporaryPassword = this.random.temporaryPassword();
    const reset = user.resetPassword(await this.hasher.hash(temporaryPassword), cmd.actorId);
    if (!reset.ok) return reset;
    await this.users.save(user);
    await this.refreshTokens.revokeAllForUser(user.id, 'password_changed', this.clock.now());
    return ok({ temporaryPassword });
  }
}

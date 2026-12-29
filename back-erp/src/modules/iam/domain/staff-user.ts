import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type EmailAddress } from './email-address';
import { ADMIN_ROLE } from './permissions';

export type StaffUserStatus = 'invited' | 'active' | 'suspended' | 'deactivated';
export type PendingStep = 'password_change' | 'totp_enrollment';

/** Bloqueo tras intentos fallidos (CLAUDE.md: ERP con bloqueo). */
export interface LockoutPolicy {
  readonly maxFailedAttempts: number;
  readonly lockDurationMs: number;
}

export const DEFAULT_LOCKOUT_POLICY: LockoutPolicy = {
  maxFailedAttempts: 5,
  lockDurationMs: 15 * 60_000,
};

/** Roles que exigen 2FA activo antes de operar (back-erp/CLAUDE.md: obligatorio para `admin`). */
const ROLES_REQUIRING_TOTP: readonly string[] = [ADMIN_ROLE];

export interface StaffUserProps {
  email: EmailAddress;
  fullName: string;
  passwordHash: string | null;
  status: StaffUserStatus;
  /** Secreto TOTP cifrado (opaco para el dominio). Con `totpEnabledAt` nulo = enrolamiento pendiente. */
  totpSecretEncrypted: string | null;
  totpEnabledAt: Date | null;
  mustChangePassword: boolean;
  failedAttempts: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  roleCodes: string[];
  /**
   * Quién asignó los roles en esta operación (auditoría en `user_roles.assigned_by_user_id`).
   * `null` = el sistema (primer admin) o sin cambios de roles.
   */
  rolesAssignedBy: string | null;
  createdAt: Date;
  /** Concurrencia optimista: el repositorio rechaza guardar si cambió en BD. */
  version: number;
}

/**
 * Usuario del personal (ERP + backoffice del e-commerce). Protege las reglas de acceso:
 * estado de la cuenta, bloqueo por intentos fallidos, contraseña temporal y 2FA.
 */
export class StaffUser extends AggregateRoot {
  private constructor(
    id: string,
    private props: StaffUserProps,
  ) {
    super(id);
  }

  /** Alta con contraseña temporal: queda `invited` hasta que la cambie. */
  static create(input: {
    id: string;
    email: EmailAddress;
    fullName: string;
    temporaryPasswordHash: string;
    roleCodes: readonly string[];
    /** Administrador que da el alta; `null` para el primer admin (comando de arranque). */
    createdBy: string | null;
    now: Date;
  }): Result<StaffUser, DomainError> {
    const fullName = input.fullName.trim().replace(/\s+/g, ' ');
    if (fullName.length < 2 || fullName.length > 160) {
      return err(
        DomainError.validation('iam.invalid_full_name', 'El nombre debe tener entre 2 y 160 caracteres'),
      );
    }
    return ok(
      new StaffUser(input.id, {
        email: input.email,
        fullName,
        passwordHash: input.temporaryPasswordHash,
        status: 'invited',
        totpSecretEncrypted: null,
        totpEnabledAt: null,
        mustChangePassword: true,
        failedAttempts: 0,
        lockedUntil: null,
        lastLoginAt: null,
        roleCodes: [...new Set(input.roleCodes)].sort(),
        rolesAssignedBy: input.createdBy,
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  /** Reconstrucción desde persistencia (sin validar: ya cumplió las reglas al guardarse). */
  static restore(id: string, props: StaffUserProps): StaffUser {
    return new StaffUser(id, { ...props, roleCodes: [...props.roleCodes] });
  }

  get email(): EmailAddress {
    return this.props.email;
  }
  get fullName(): string {
    return this.props.fullName;
  }
  get passwordHash(): string | null {
    return this.props.passwordHash;
  }
  get status(): StaffUserStatus {
    return this.props.status;
  }
  get roleCodes(): readonly string[] {
    return this.props.roleCodes;
  }
  get totpSecretEncrypted(): string | null {
    return this.props.totpSecretEncrypted;
  }
  get isTotpEnabled(): boolean {
    return this.props.totpEnabledAt !== null;
  }
  get version(): number {
    return this.props.version;
  }

  /** Copia de solo lectura para el mapper de persistencia. */
  snapshot(): Readonly<StaffUserProps> {
    return { ...this.props, roleCodes: [...this.props.roleCodes] };
  }

  /** Pasos obligatorios antes de operar (se reflejan en el claim `pending` del JWT). */
  get pendingSteps(): PendingStep[] {
    const steps: PendingStep[] = [];
    if (this.props.mustChangePassword) steps.push('password_change');
    if (!this.isTotpEnabled && this.props.roleCodes.some((r) => ROLES_REQUIRING_TOTP.includes(r))) {
      steps.push('totp_enrollment');
    }
    return steps;
  }

  /** ¿Puede intentar iniciar sesión ahora? (cuenta habilitada y sin bloqueo vigente). */
  ensureCanAuthenticate(now: Date): Result<void, DomainError> {
    if (this.props.status === 'suspended' || this.props.status === 'deactivated') {
      return err(DomainError.unauthorized('iam.account_disabled', 'La cuenta está deshabilitada'));
    }
    if (this.props.lockedUntil !== null && this.props.lockedUntil > now) {
      return err(
        DomainError.unauthorized('iam.account_locked', 'La cuenta está bloqueada temporalmente', {
          lockedUntil: this.props.lockedUntil.toISOString(),
        }),
      );
    }
    return ok(undefined);
  }

  /** Contraseña o código 2FA incorrecto. Al llegar al máximo, bloquea y reinicia el contador. */
  registerFailedLogin(now: Date, policy: LockoutPolicy = DEFAULT_LOCKOUT_POLICY): void {
    const attempts = this.props.failedAttempts + 1;
    if (attempts >= policy.maxFailedAttempts) {
      this.props.failedAttempts = 0;
      this.props.lockedUntil = new Date(now.getTime() + policy.lockDurationMs);
    } else {
      this.props.failedAttempts = attempts;
    }
  }

  registerSuccessfulLogin(now: Date): void {
    this.props.failedAttempts = 0;
    this.props.lockedUntil = null;
    this.props.lastLoginAt = now;
  }

  /** La fortaleza se valida antes de hashear (el dominio nunca ve la contraseña en claro guardada). */
  changePassword(newPasswordHash: string): void {
    this.props.passwordHash = newPasswordHash;
    this.props.mustChangePassword = false;
    if (this.props.status === 'invited') this.props.status = 'active';
  }

  startTotpEnrollment(encryptedSecret: string): Result<void, DomainError> {
    if (this.isTotpEnabled) {
      return err(
        DomainError.conflict('iam.totp_already_enabled', 'La verificación en dos pasos ya está activa'),
      );
    }
    this.props.totpSecretEncrypted = encryptedSecret;
    return ok(undefined);
  }

  /** Activa 2FA tras verificar un código del secreto pendiente (lo hace la aplicación). */
  confirmTotpEnrollment(now: Date): Result<void, DomainError> {
    if (this.isTotpEnabled) {
      return err(
        DomainError.conflict('iam.totp_already_enabled', 'La verificación en dos pasos ya está activa'),
      );
    }
    if (this.props.totpSecretEncrypted === null) {
      return err(
        DomainError.businessRule('iam.totp_enrollment_not_started', 'Primero inicia la activación de 2FA'),
      );
    }
    this.props.totpEnabledAt = now;
    return ok(undefined);
  }

  /** Suspende la cuenta: no puede entrar hasta que la reactiven. Nadie se suspende a sí mismo. */
  suspend(actorId: string): Result<void, DomainError> {
    if (actorId === this.id) {
      return err(
        DomainError.forbidden('iam.cannot_change_own_account', 'No puedes suspender tu propia cuenta'),
      );
    }
    if (this.props.status === 'suspended' || this.props.status === 'deactivated') {
      return err(DomainError.conflict('iam.account_already_disabled', 'La cuenta ya está deshabilitada'));
    }
    this.props.status = 'suspended';
    return ok(undefined);
  }

  /** Reactiva una cuenta suspendida: vuelve a `invited` si nunca cambió su contraseña temporal. */
  reactivate(actorId: string): Result<void, DomainError> {
    if (actorId === this.id) {
      return err(
        DomainError.forbidden('iam.cannot_change_own_account', 'No puedes reactivar tu propia cuenta'),
      );
    }
    if (this.props.status !== 'suspended') {
      return err(DomainError.conflict('iam.account_not_suspended', 'La cuenta no está suspendida'));
    }
    this.props.status = this.props.mustChangePassword ? 'invited' : 'active';
    this.props.failedAttempts = 0;
    this.props.lockedUntil = null;
    return ok(undefined);
  }

  /**
   * Restablece la contraseña con una temporal (olvido o bloqueo): debe cambiarla al entrar y
   * se quita el bloqueo por intentos. La propia se cambia con `changePassword`.
   */
  resetPassword(temporaryPasswordHash: string, actorId: string): Result<void, DomainError> {
    if (actorId === this.id) {
      return err(
        DomainError.forbidden('iam.cannot_change_own_account', 'Cambia tu contraseña desde tu cuenta'),
      );
    }
    if (this.props.status === 'suspended' || this.props.status === 'deactivated') {
      return err(DomainError.conflict('iam.account_disabled', 'La cuenta está deshabilitada'));
    }
    this.props.passwordHash = temporaryPasswordHash;
    this.props.mustChangePassword = true;
    this.props.failedAttempts = 0;
    this.props.lockedUntil = null;
    return ok(undefined);
  }

  /** Reemplaza los roles. Nadie cambia sus propios roles (evita autoescalar o quedarse sin admin). */
  assignRoles(roleCodes: readonly string[], actorId: string): Result<void, DomainError> {
    if (actorId === this.id) {
      return err(DomainError.forbidden('iam.cannot_change_own_roles', 'No puedes cambiar tus propios roles'));
    }
    this.props.roleCodes = [...new Set(roleCodes)].sort();
    this.props.rolesAssignedBy = actorId;
    return ok(undefined);
  }
}

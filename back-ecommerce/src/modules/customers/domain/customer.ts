import { AggregateRoot, type DomainEvent, DomainError, err, ok, type Result } from '@commerce/kernel';
import { IdentityDocument, type IdentityDocumentType } from '@commerce/peru';
import { type EmailAddress, PhoneNumber } from './contact';

/**
 * Cliente de la tienda (doc 08 §1) con su credencial (tabla `customer_credentials`, 1:1).
 * Un invitado no es un `Customer`: sus datos quedan en el pedido.
 */

export type CustomerStatus = 'active' | 'blocked' | 'anonymized';

export interface LockoutPolicy {
  readonly maxFailedAttempts: number;
  readonly lockDurationMs: number;
}

export const DEFAULT_LOCKOUT_POLICY: LockoutPolicy = { maxFailedAttempts: 5, lockDurationMs: 15 * 60_000 };

const NAME_MAX = 100;

export interface CustomerDocument {
  readonly type: IdentityDocumentType;
  readonly number: string;
}

export interface CustomerProps {
  readonly id: string;
  readonly email: string;
  readonly emailNormalized: string;
  readonly emailVerifiedAt: Date | null;
  readonly phone: string | null;
  readonly firstName: string;
  readonly lastName: string;
  readonly document: CustomerDocument | null;
  readonly status: CustomerStatus;
  /** Hash argon2id; null = cuenta sin contraseña (p. ej. creada en un checkout futuro). */
  readonly passwordHash: string | null;
  readonly passwordUpdatedAt: Date | null;
  readonly failedAttempts: number;
  readonly lockedUntil: Date | null;
  readonly lastLoginAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
}

export interface ProfilePatch {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly phone?: string | null;
  readonly document?: { readonly type: IdentityDocumentType; readonly number: string } | null;
}

export interface CustomerEvent extends DomainEvent {
  readonly eventType: 'CustomerRegistered' | 'CustomerChanged';
}

export class Customer extends AggregateRoot {
  private constructor(private props: CustomerProps) {
    super(props.id);
  }

  static register(input: {
    id: string;
    email: EmailAddress;
    firstName: string;
    lastName: string;
    phone?: string | null;
    passwordHash: string;
    now: Date;
  }): Result<Customer, DomainError> {
    const names = validNames(input.firstName, input.lastName);
    if (!names.ok) return names;
    const phone = validPhone(input.phone ?? null);
    if (!phone.ok) return phone;
    const customer = new Customer({
      id: input.id,
      email: input.email.value,
      emailNormalized: input.email.normalized,
      emailVerifiedAt: null,
      phone: phone.value,
      firstName: names.value.firstName,
      lastName: names.value.lastName,
      document: null,
      status: 'active',
      passwordHash: input.passwordHash,
      passwordUpdatedAt: input.now,
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
      createdAt: input.now,
      version: 0,
    });
    customer.record({
      eventType: 'CustomerRegistered',
      aggregateId: input.id,
      occurredAt: input.now,
    } satisfies CustomerEvent);
    return ok(customer);
  }

  static restore(props: CustomerProps): Customer {
    return new Customer(props);
  }

  get email(): string {
    return this.props.email;
  }
  get fullName(): string {
    return `${this.props.firstName} ${this.props.lastName}`;
  }
  get passwordHash(): string | null {
    return this.props.passwordHash;
  }
  get isEmailVerified(): boolean {
    return this.props.emailVerifiedAt !== null;
  }
  get isActive(): boolean {
    return this.props.status === 'active';
  }
  get version(): number {
    return this.props.version;
  }
  /** Palabras que la contraseña no debe contener. */
  get personalWords(): string[] {
    const local = this.props.email.slice(0, this.props.email.lastIndexOf('@'));
    return [local, ...this.props.firstName.split(/\s+/), ...this.props.lastName.split(/\s+/)];
  }

  snapshot(): CustomerProps {
    return this.props;
  }

  ensureCanAuthenticate(now: Date): Result<void, DomainError> {
    if (this.props.status !== 'active' || this.props.passwordHash === null) {
      // Bloqueada o anonimizada: mismo mensaje que credenciales inválidas (no revela el estado).
      return err(
        DomainError.unauthorized('customers.invalid_credentials', 'Correo o contraseña incorrectos'),
      );
    }
    if (this.props.lockedUntil !== null && this.props.lockedUntil > now) {
      return err(
        DomainError.unauthorized(
          'customers.account_locked',
          'Demasiados intentos fallidos; vuelve a intentarlo en unos minutos o restablece tu contraseña',
          { lockedUntil: this.props.lockedUntil.toISOString() },
        ),
      );
    }
    return ok(undefined);
  }

  /** Contraseña incorrecta. Al llegar al máximo, bloquea un rato y reinicia el contador. */
  registerFailedLogin(now: Date, policy: LockoutPolicy = DEFAULT_LOCKOUT_POLICY): void {
    const attempts = this.props.failedAttempts + 1;
    this.props =
      attempts >= policy.maxFailedAttempts
        ? { ...this.props, failedAttempts: 0, lockedUntil: new Date(now.getTime() + policy.lockDurationMs) }
        : { ...this.props, failedAttempts: attempts };
    this.changed(now);
  }

  registerSuccessfulLogin(now: Date): void {
    this.props = { ...this.props, failedAttempts: 0, lockedUntil: null, lastLoginAt: now };
    this.changed(now);
  }

  /** Nueva contraseña (ya validada y hasheada). Levanta el bloqueo por intentos. */
  changePassword(passwordHash: string, now: Date): void {
    this.props = {
      ...this.props,
      passwordHash,
      passwordUpdatedAt: now,
      failedAttempts: 0,
      lockedUntil: null,
    };
    this.changed(now);
  }

  /** Confirma el correo si el enlace es del correo vigente. Idempotente. */
  verifyEmail(email: string, now: Date): Result<void, DomainError> {
    if (email !== this.props.email) {
      return err(
        DomainError.businessRule(
          'customers.verification_email_mismatch',
          'El enlace es de otro correo; pide uno nuevo',
        ),
      );
    }
    if (this.props.emailVerifiedAt === null) {
      this.props = { ...this.props, emailVerifiedAt: now };
      this.changed(now);
    }
    return ok(undefined);
  }

  updateProfile(patch: ProfilePatch, now: Date): Result<void, DomainError> {
    let next = this.props;
    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      const names = validNames(patch.firstName ?? next.firstName, patch.lastName ?? next.lastName);
      if (!names.ok) return names;
      next = { ...next, ...names.value };
    }
    if (patch.phone !== undefined) {
      const phone = validPhone(patch.phone);
      if (!phone.ok) return phone;
      next = { ...next, phone: phone.value };
    }
    if (patch.document !== undefined) {
      if (patch.document === null) {
        next = { ...next, document: null };
      } else {
        const document = IdentityDocument.create(patch.document.type, patch.document.number);
        if (!document.ok) return document;
        next = { ...next, document: { type: document.value.type, number: document.value.number } };
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(this.props)) {
      this.props = next;
      this.changed(now);
    }
    return ok(undefined);
  }

  private changed(now: Date): void {
    this.record({
      eventType: 'CustomerChanged',
      aggregateId: this.id,
      occurredAt: now,
    } satisfies CustomerEvent);
  }
}

function validNames(
  firstName: string,
  lastName: string,
): Result<{ firstName: string; lastName: string }, DomainError> {
  const first = firstName.trim().replace(/\s+/g, ' ');
  const last = lastName.trim().replace(/\s+/g, ' ');
  if (first.length === 0 || last.length === 0 || first.length > NAME_MAX || last.length > NAME_MAX) {
    return err(
      DomainError.validation(
        'customers.invalid_name',
        `Nombres y apellidos son obligatorios (hasta ${NAME_MAX} caracteres)`,
      ),
    );
  }
  return ok({ firstName: first, lastName: last });
}

function validPhone(raw: string | null): Result<string | null, DomainError> {
  if (raw === null || raw.trim() === '') return ok(null);
  const phone = PhoneNumber.create(raw);
  return phone.ok ? ok(phone.value.value) : phone;
}

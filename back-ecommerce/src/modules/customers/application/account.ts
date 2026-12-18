import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { type ConsentState, currentConsents, type OptionalPurpose } from '../domain/consent';
import { checkPasswordStrength, EmailAddress } from '../domain/contact';
import { type Customer, type CustomerDocument, type ProfilePatch } from '../domain/customer';
import {
  CONSENT_REPOSITORY,
  type ConsentRepository,
  CUSTOMER_REPOSITORY,
  type CustomerRepository,
  REFRESH_TOKEN_REPOSITORY,
  type RefreshTokenRepository,
} from '../domain/repositories';
import { type ClientContext } from '../domain/session';
import { consentEvents } from './authentication';
import { GuestOrderLinking } from './guest-orders';
import { PASSWORD_HASHER, type PasswordHasher } from './ports';
import { AccountLinks, CustomerSessions, type SessionTokens } from './session.service';

const notFound = () => DomainError.notFound('customers.not_found', 'La cuenta no existe');

async function activeCustomer(
  customers: CustomerRepository,
  id: string,
): Promise<Result<Customer, DomainError>> {
  const customer = await customers.findById(id);
  return customer === null || !customer.isActive ? err(notFound()) : ok(customer);
}

// ─── Verificación de correo ───────────────────────────────────────────────────

export class VerifyEmailCommand {
  constructor(readonly token: string) {}
}

@CommandHandler(VerifyEmailCommand)
export class VerifyEmailHandler implements ICommandHandler<VerifyEmailCommand, Result<void, DomainError>> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly links: AccountLinks,
    private readonly guestOrders: GuestOrderLinking,
  ) {}

  async execute({ token }: VerifyEmailCommand): Promise<Result<void, DomainError>> {
    const now = this.clock.now();
    const link = await this.links.find('email_verification', token);
    if (link === null) return err(invalidLink());
    const customer = await activeCustomer(this.customers, link.customerId);
    if (!customer.ok) return customer;
    const consumed = link.consume(now);
    if (!consumed.ok) return consumed;
    const verified = customer.value.verifyEmail(link.email, now);
    if (!verified.ok) return verified;
    await this.links.markUsed('email_verification', link);
    await this.customers.saveCredential(customer.value);
    await this.guestOrders.link(customer.value);
    return ok(undefined);
  }
}

export class ResendVerificationCommand {
  constructor(readonly customerId: string) {}
}

/** Reenvía el enlace (si el correo no está verificado y no se envió uno hace un momento). */
@CommandHandler(ResendVerificationCommand)
export class ResendVerificationHandler implements ICommandHandler<
  ResendVerificationCommand,
  Result<{ sent: boolean }, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    private readonly links: AccountLinks,
  ) {}

  async execute({ customerId }: ResendVerificationCommand): Promise<Result<{ sent: boolean }, DomainError>> {
    const customer = await activeCustomer(this.customers, customerId);
    if (!customer.ok) return customer;
    if (customer.value.isEmailVerified) return ok({ sent: false });
    const sent = await this.links.send('email_verification', customer.value);
    return sent
      ? ok({ sent })
      : err(
          DomainError.businessRule(
            'customers.email_cooldown',
            'Ya te enviamos un enlace hace un momento; revisa tu correo',
          ),
        );
  }
}

// ─── Contraseña ───────────────────────────────────────────────────────────────

export class RequestPasswordResetCommand {
  constructor(
    readonly email: string,
    readonly client: ClientContext,
  ) {}
}

/** Siempre responde igual (exista o no la cuenta): no revela qué correos están registrados. */
@CommandHandler(RequestPasswordResetCommand)
export class RequestPasswordResetHandler implements ICommandHandler<RequestPasswordResetCommand, void> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    private readonly links: AccountLinks,
  ) {}

  async execute({ email, client }: RequestPasswordResetCommand): Promise<void> {
    const address = EmailAddress.create(email);
    const customer = address.ok ? await this.customers.findByEmail(address.value) : null;
    if (customer !== null && customer.isActive) await this.links.send('password_reset', customer, client.ip);
  }
}

export class ResetPasswordCommand {
  constructor(
    readonly token: string,
    readonly newPassword: string,
  ) {}
}

/**
 * Nueva contraseña con un enlace de un solo uso: cierra todas las sesiones, levanta el
 * bloqueo y, como el enlace prueba que el correo es suyo, lo da por verificado.
 */
@CommandHandler(ResetPasswordCommand)
export class ResetPasswordHandler implements ICommandHandler<
  ResetPasswordCommand,
  Result<void, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly links: AccountLinks,
    private readonly guestOrders: GuestOrderLinking,
  ) {}

  async execute({ token, newPassword }: ResetPasswordCommand): Promise<Result<void, DomainError>> {
    const now = this.clock.now();
    const link = await this.links.find('password_reset', token);
    if (link === null) return err(invalidLink());
    const found = await activeCustomer(this.customers, link.customerId);
    if (!found.ok) return found;
    const customer = found.value;
    const strong = checkPasswordStrength(newPassword, customer.personalWords);
    if (!strong.ok) return strong;
    const consumed = link.consume(now);
    if (!consumed.ok) return consumed;

    customer.changePassword(await this.hasher.hash(newPassword), now);
    if (link.email === customer.email) customer.verifyEmail(link.email, now);
    await this.links.markUsed('password_reset', link);
    await this.customers.saveCredential(customer);
    await this.refreshTokens.revokeAllForCustomer(customer.id, 'password_changed', now);
    await this.guestOrders.link(customer);
    return ok(undefined);
  }
}

export class ChangePasswordCommand {
  constructor(
    readonly customerId: string,
    readonly currentPassword: string,
    readonly newPassword: string,
    readonly client: ClientContext,
  ) {}
}

/** Cambia la contraseña con la actual; cierra las demás sesiones y abre una nueva. */
@CommandHandler(ChangePasswordCommand)
export class ChangePasswordHandler implements ICommandHandler<
  ChangePasswordCommand,
  Result<SessionTokens, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: CustomerSessions,
  ) {}

  async execute(cmd: ChangePasswordCommand): Promise<Result<SessionTokens, DomainError>> {
    const now = this.clock.now();
    const found = await activeCustomer(this.customers, cmd.customerId);
    if (!found.ok) return found;
    const customer = found.value;
    if (!(await this.hasher.verify(customer.passwordHash, cmd.currentPassword))) {
      return err(DomainError.validation('customers.wrong_password', 'La contraseña actual no es correcta'));
    }
    const strong = checkPasswordStrength(cmd.newPassword, customer.personalWords);
    if (!strong.ok) return strong;
    if (cmd.newPassword === cmd.currentPassword) {
      return err(
        DomainError.validation('customers.password_unchanged', 'La nueva contraseña debe ser distinta'),
      );
    }
    customer.changePassword(await this.hasher.hash(cmd.newPassword), now);
    await this.customers.saveCredential(customer);
    await this.refreshTokens.revokeAllForCustomer(customer.id, 'password_changed', now);
    return ok(await this.sessions.open(customer, cmd.client));
  }
}

// ─── Perfil y consentimientos ─────────────────────────────────────────────────

export class UpdateProfileCommand {
  constructor(
    readonly customerId: string,
    readonly expectedVersion: number,
    readonly patch: ProfilePatch,
  ) {}
}

@CommandHandler(UpdateProfileCommand)
export class UpdateProfileHandler implements ICommandHandler<
  UpdateProfileCommand,
  Result<{ version: number }, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: UpdateProfileCommand): Promise<Result<{ version: number }, DomainError>> {
    const found = await activeCustomer(this.customers, cmd.customerId);
    if (!found.ok) return found;
    const customer = found.value;
    if (customer.version !== cmd.expectedVersion) {
      return err(
        DomainError.conflict(
          'customers.version_mismatch',
          'Tus datos cambiaron en otra pestaña; recarga la página',
          {
            currentVersion: customer.version,
          },
        ),
      );
    }
    const updated = customer.updateProfile(cmd.patch, this.clock.now());
    if (!updated.ok) return updated;
    if (customer.pullDomainEvents().length === 0) return ok({ version: customer.version });
    await this.customers.save(customer);
    return ok({ version: customer.version + 1 });
  }
}

export class SetConsentCommand {
  constructor(
    readonly customerId: string,
    readonly purpose: OptionalPurpose,
    readonly granted: boolean,
    readonly client: ClientContext,
  ) {}
}

/** Otorga o retira un consentimiento opcional (marketing…): siempre un hecho nuevo. */
@CommandHandler(SetConsentCommand)
export class SetConsentHandler implements ICommandHandler<
  SetConsentCommand,
  Result<ConsentState[], DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(CONSENT_REPOSITORY) private readonly consents: ConsentRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: SetConsentCommand): Promise<Result<ConsentState[], DomainError>> {
    const found = await activeCustomer(this.customers, cmd.customerId);
    if (!found.ok) return found;
    const current = currentConsents(await this.consents.history(cmd.customerId));
    const state = current.find((consent) => consent.purpose === cmd.purpose);
    if (state?.granted !== cmd.granted) {
      const events = await consentEvents(this.consents, this.ids, {
        customerId: cmd.customerId,
        purposes: [cmd.purpose],
        action: cmd.granted ? 'granted' : 'revoked',
        channel: 'web_account',
        client: cmd.client,
        now: this.clock.now(),
      });
      await this.consents.record(events);
    }
    return ok(currentConsents(await this.consents.history(cmd.customerId)));
  }
}

export interface CustomerProfileView {
  readonly id: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone: string | null;
  readonly document: CustomerDocument | null;
  readonly consents: readonly ConsentState[];
  readonly createdAt: Date;
  readonly version: number;
}

export class GetProfileQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(GetProfileQuery)
export class GetProfileHandler implements IQueryHandler<
  GetProfileQuery,
  Result<CustomerProfileView, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(CONSENT_REPOSITORY) private readonly consents: ConsentRepository,
  ) {}

  async execute({ customerId }: GetProfileQuery): Promise<Result<CustomerProfileView, DomainError>> {
    const found = await activeCustomer(this.customers, customerId);
    if (!found.ok) return found;
    const s = found.value.snapshot();
    return ok({
      id: s.id,
      email: s.email,
      emailVerified: s.emailVerifiedAt !== null,
      firstName: s.firstName,
      lastName: s.lastName,
      phone: s.phone,
      document: s.document,
      consents: currentConsents(await this.consents.history(customerId)),
      createdAt: s.createdAt,
      version: s.version,
    });
  }
}

function invalidLink(): DomainError {
  return DomainError.businessRule('customers.link_expired', 'El enlace ya se usó o venció; pide uno nuevo');
}

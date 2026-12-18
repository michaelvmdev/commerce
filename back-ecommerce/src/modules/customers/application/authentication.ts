import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type ConsentEvent,
  type ConsentPurpose,
  LEGAL_DOCUMENT_FOR,
  registrationConsents,
} from '../domain/consent';
import { checkPasswordStrength, EmailAddress } from '../domain/contact';
import { Customer } from '../domain/customer';
import {
  CONSENT_REPOSITORY,
  type ConsentRepository,
  CUSTOMER_REPOSITORY,
  type CustomerRepository,
  LOGIN_ATTEMPT_LOG,
  type LoginAttemptLog,
  REFRESH_TOKEN_REPOSITORY,
  type RefreshTokenRepository,
} from '../domain/repositories';
import { type ClientContext } from '../domain/session';
import {
  CUSTOMER_AUTH_SETTINGS,
  type CustomerAuthSettings,
  PASSWORD_HASHER,
  type PasswordHasher,
  SECURE_RANDOM,
  type SecureRandom,
} from './ports';
import { AccountLinks, CustomerSessions, type SessionTokens } from './session.service';
import { GuestOrderLinking } from './guest-orders';

const invalidCredentials = () =>
  DomainError.unauthorized('customers.invalid_credentials', 'Correo o contraseña incorrectos');

/** Hechos de consentimiento con la versión vigente del texto legal de cada finalidad. */
export async function consentEvents(
  consents: ConsentRepository,
  ids: IdGenerator,
  input: {
    customerId: string;
    purposes: readonly ConsentPurpose[];
    action: 'granted' | 'revoked';
    channel: string;
    client: ClientContext;
    now: Date;
  },
): Promise<ConsentEvent[]> {
  return Promise.all(
    input.purposes.map(async (purpose) => {
      const code = LEGAL_DOCUMENT_FOR[purpose];
      return {
        id: ids.next(),
        customerId: input.customerId,
        purpose,
        action: input.action,
        legalDocumentVersionId:
          code === undefined ? null : await consents.currentLegalVersion(code, input.now),
        channel: input.channel,
        ip: input.client.ip,
        userAgent: input.client.userAgent,
        occurredAt: input.now,
      };
    }),
  );
}

// ─── Registro ─────────────────────────────────────────────────────────────────

export interface RegistrationInput {
  readonly email: string;
  readonly password: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone?: string | null;
  readonly acceptTerms: boolean;
  readonly acceptPrivacy: boolean;
  /** Separado y no premarcado (Ley 29733). */
  readonly marketingEmail: boolean;
}

export class RegisterCustomerCommand {
  constructor(
    readonly input: RegistrationInput,
    readonly client: ClientContext,
  ) {}
}

/**
 * Alta con correo y contraseña: guarda cliente, credencial y consentimientos (con la versión
 * del texto legal vigente), envía el enlace de verificación y abre la sesión.
 */
@CommandHandler(RegisterCustomerCommand)
export class RegisterCustomerHandler implements ICommandHandler<
  RegisterCustomerCommand,
  Result<SessionTokens, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(CONSENT_REPOSITORY) private readonly consents: ConsentRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: CustomerSessions,
    private readonly links: AccountLinks,
  ) {}

  async execute({ input, client }: RegisterCustomerCommand): Promise<Result<SessionTokens, DomainError>> {
    const now = this.clock.now();
    const email = EmailAddress.create(input.email);
    if (!email.ok) return email;
    const purposes = registrationConsents(input);
    if (!purposes.ok) return purposes;
    const strong = checkPasswordStrength(input.password, [
      email.value.localPart,
      ...input.firstName.split(/\s+/),
      ...input.lastName.split(/\s+/),
    ]);
    if (!strong.ok) return strong;
    if ((await this.customers.findByEmail(email.value)) !== null) {
      return err(
        DomainError.conflict(
          'customers.email_taken',
          'Ya existe una cuenta con ese correo; inicia sesión o recupera tu contraseña',
        ),
      );
    }

    const registered = Customer.register({
      id: this.ids.next(),
      email: email.value,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone ?? null,
      passwordHash: await this.hasher.hash(input.password),
      now,
    });
    if (!registered.ok) return registered;
    const customer = registered.value;
    const events = await consentEvents(this.consents, this.ids, {
      customerId: customer.id,
      purposes: purposes.value,
      action: 'granted',
      channel: 'web_registration',
      client,
      now,
    });
    await this.customers.create(customer, events);
    await this.links.send('email_verification', customer);
    return ok(await this.sessions.open(customer, client));
  }
}

// ─── Login ────────────────────────────────────────────────────────────────────

export class LoginCustomerCommand {
  constructor(
    readonly email: string,
    readonly password: string,
    readonly client: ClientContext,
  ) {}
}

/** Login con bloqueo tras intentos fallidos y registro de cada intento. No revela si el correo existe. */
@CommandHandler(LoginCustomerCommand)
export class LoginCustomerHandler implements ICommandHandler<
  LoginCustomerCommand,
  Result<SessionTokens, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(LOGIN_ATTEMPT_LOG) private readonly attempts: LoginAttemptLog,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(CUSTOMER_AUTH_SETTINGS) private readonly settings: CustomerAuthSettings,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: CustomerSessions,
    private readonly guestOrders: GuestOrderLinking,
  ) {}

  async execute(cmd: LoginCustomerCommand): Promise<Result<SessionTokens, DomainError>> {
    const now = this.clock.now();
    const email = EmailAddress.create(cmd.email);
    const customer = email.ok ? await this.customers.findByEmail(email.value) : null;
    const log = (succeeded: boolean, reason: string | null) =>
      this.attempts.record({
        email: email.ok ? email.value.value : cmd.email.trim().toLowerCase().slice(0, 254),
        customerId: customer?.id ?? null,
        succeeded,
        reason,
        ip: cmd.client.ip,
        userAgent: cmd.client.userAgent,
        at: now,
      });

    if (customer === null) {
      await this.hasher.verify(null, cmd.password); // mismo costo que con un cliente real
      await log(false, 'unknown_email');
      return err(invalidCredentials());
    }
    const allowed = customer.ensureCanAuthenticate(now);
    if (!allowed.ok) {
      await log(false, allowed.error.code);
      return allowed;
    }
    if (!(await this.hasher.verify(customer.passwordHash, cmd.password))) {
      customer.registerFailedLogin(now, this.settings.lockout);
      await this.customers.saveCredential(customer);
      await log(false, 'invalid_password');
      return err(invalidCredentials());
    }
    customer.registerSuccessfulLogin(now);
    await this.customers.saveCredential(customer);
    await log(true, null);
    await this.guestOrders.link(customer);
    return ok(await this.sessions.open(customer, cmd.client));
  }
}

// ─── Refresh y logout ─────────────────────────────────────────────────────────

export class RefreshCustomerSessionCommand {
  constructor(
    readonly refreshToken: string,
    readonly client: ClientContext,
  ) {}
}

/** Rota el refresh token. Uno ya rotado (o dos requests a la vez) = robo probable: revoca la familia. */
@CommandHandler(RefreshCustomerSessionCommand)
export class RefreshCustomerSessionHandler implements ICommandHandler<
  RefreshCustomerSessionCommand,
  Result<SessionTokens, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sessions: CustomerSessions,
  ) {}

  async execute(cmd: RefreshCustomerSessionCommand): Promise<Result<SessionTokens, DomainError>> {
    const now = this.clock.now();
    const current =
      cmd.refreshToken === ''
        ? null
        : await this.refreshTokens.findByHash(this.random.hash(cmd.refreshToken));
    if (current === null) return err(invalidRefreshToken());
    if (current.isRevoked) {
      return current.revokedReason === 'rotated'
        ? this.reuseDetected(current.familyId, now)
        : err(invalidRefreshToken());
    }
    if (current.isExpired(now)) {
      return err(
        DomainError.unauthorized('customers.session_expired', 'Tu sesión expiró; inicia sesión otra vez'),
      );
    }
    const customer = await this.customers.findById(current.customerId);
    if (customer === null || !customer.isActive) {
      await this.refreshTokens.revokeFamily(current.familyId, 'account_disabled', now);
      return err(invalidRefreshToken());
    }
    const session = await this.sessions.rotate(customer, current, cmd.client);
    return session === null ? this.reuseDetected(current.familyId, now) : ok(session);
  }

  private async reuseDetected(familyId: string, now: Date): Promise<Result<SessionTokens, DomainError>> {
    await this.refreshTokens.revokeFamily(familyId, 'reuse_detected', now);
    return err(
      DomainError.unauthorized(
        'customers.session_reused',
        'Se detectó un uso indebido de tu sesión; por seguridad, inicia sesión otra vez',
      ),
    );
  }
}

function invalidRefreshToken(): DomainError {
  return DomainError.unauthorized(
    'customers.invalid_session',
    'Tu sesión no es válida; inicia sesión otra vez',
  );
}

export class LogoutCustomerCommand {
  constructor(readonly refreshToken: string | undefined) {}
}

/** Cierra la sesión (toda la familia del refresh token). Idempotente. */
@CommandHandler(LogoutCustomerCommand)
export class LogoutCustomerHandler implements ICommandHandler<LogoutCustomerCommand, void> {
  constructor(
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ refreshToken }: LogoutCustomerCommand): Promise<void> {
    if (refreshToken === undefined || refreshToken === '') return;
    const token = await this.refreshTokens.findByHash(this.random.hash(refreshToken));
    if (token !== null && !token.isRevoked) {
      await this.refreshTokens.revokeFamily(token.familyId, 'logout', this.clock.now());
    }
  }
}

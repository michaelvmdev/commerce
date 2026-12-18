import { FixedClock, type IdGenerator } from '@commerce/kernel';
import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { type ConsentEvent } from '../domain/consent';
import { type EmailAddress } from '../domain/contact';
import { Customer, type CustomerProps } from '../domain/customer';
import {
  type ConsentRepository,
  type CustomerRepository,
  type LoginAttemptLog,
  type OneTimeTokenKind,
  type OneTimeTokenRepository,
  type RefreshTokenRepository,
} from '../domain/repositories';
import {
  OneTimeToken,
  RefreshToken,
  type RefreshTokenProps,
  type RefreshTokenRevocationReason,
} from '../domain/session';
import {
  ChangePasswordCommand,
  ChangePasswordHandler,
  GetProfileHandler,
  GetProfileQuery,
  RequestPasswordResetCommand,
  RequestPasswordResetHandler,
  ResendVerificationCommand,
  ResendVerificationHandler,
  ResetPasswordCommand,
  ResetPasswordHandler,
  SetConsentCommand,
  SetConsentHandler,
  UpdateProfileCommand,
  UpdateProfileHandler,
  VerifyEmailCommand,
  VerifyEmailHandler,
} from './account';
import { storefrontLink } from './account-emails';
import { GuestOrderLinking } from './guest-orders';
import {
  LoginCustomerCommand,
  LoginCustomerHandler,
  LogoutCustomerCommand,
  LogoutCustomerHandler,
  RefreshCustomerSessionCommand,
  RefreshCustomerSessionHandler,
  RegisterCustomerCommand,
  RegisterCustomerHandler,
  type RegistrationInput,
} from './authentication';
import { type CustomerAuthSettings, type PasswordHasher, type SecureRandom } from './ports';
import { AccountLinks, CustomerSessions } from './session.service';

const NOW = new Date('2026-12-13T15:00:00Z');
const CLIENT = { ip: '190.0.0.1', userAgent: 'jest' };
const PASSWORD = 'lluvia en miraflores';

class FakeCustomers implements CustomerRepository {
  rows = new Map<string, CustomerProps>();
  saves = 0;
  constructor(private readonly consents: FakeConsents) {}
  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? Customer.restore(row) : null;
  }
  async findByEmail(email: EmailAddress) {
    const row = [...this.rows.values()].find((r) => r.email === email.value);
    return row ? Customer.restore(row) : null;
  }
  async create(customer: Customer, consents: readonly ConsentEvent[]) {
    this.rows.set(customer.id, customer.snapshot());
    await this.consents.record(consents);
  }
  async save(customer: Customer) {
    this.saves += 1;
    this.rows.set(customer.id, { ...customer.snapshot(), version: customer.version + 1 });
  }
  async saveCredential(customer: Customer) {
    this.rows.set(customer.id, customer.snapshot());
  }
}

class FakeRefreshTokens implements RefreshTokenRepository {
  rows = new Map<string, RefreshTokenProps>();
  raceOnRotate = false;
  async save(token: RefreshToken) {
    this.rows.set(token.id, token.snapshot());
  }
  async findByHash(hash: string) {
    const row = [...this.rows.values()].find((r) => r.tokenHash === hash);
    return row ? RefreshToken.restore(row) : null;
  }
  async saveRotation(current: RefreshToken, next: RefreshToken) {
    if (this.raceOnRotate || this.rows.get(current.id)?.revokedAt !== null) return false;
    this.rows.set(current.id, current.snapshot());
    this.rows.set(next.id, next.snapshot());
    return true;
  }
  async revokeFamily(familyId: string, reason: RefreshTokenRevocationReason, now: Date) {
    this.revokeWhere((r) => r.familyId === familyId, reason, now);
  }
  async revokeAllForCustomer(customerId: string, reason: RefreshTokenRevocationReason, now: Date) {
    this.revokeWhere((r) => r.customerId === customerId, reason, now);
  }
  private revokeWhere(
    match: (r: RefreshTokenProps) => boolean,
    reason: RefreshTokenRevocationReason,
    now: Date,
  ) {
    for (const [id, row] of this.rows) {
      if (match(row) && row.revokedAt === null)
        this.rows.set(id, { ...row, revokedAt: now, revokedReason: reason });
    }
  }
  active() {
    return [...this.rows.values()].filter((r) => r.revokedAt === null);
  }
}

class FakeLinks implements OneTimeTokenRepository {
  rows: { kind: OneTimeTokenKind; token: OneTimeToken }[] = [];
  async save(kind: OneTimeTokenKind, token: OneTimeToken) {
    this.rows = [...this.rows.filter((r) => r.token.snapshot().id !== token.snapshot().id), { kind, token }];
  }
  async findByHash(kind: OneTimeTokenKind, hash: string) {
    const row = this.rows.find((r) => r.kind === kind && r.token.snapshot().tokenHash === hash);
    return row ? OneTimeToken.restore(row.token.snapshot()) : null;
  }
  async lastIssuedAt(kind: OneTimeTokenKind, customerId: string) {
    const dates = this.rows
      .filter((r) => r.kind === kind && r.token.customerId === customerId)
      .map((r) => r.token.snapshot().createdAt.getTime());
    return dates.length === 0 ? null : new Date(Math.max(...dates));
  }
}

class FakeConsents implements ConsentRepository {
  events: ConsentEvent[] = [];
  async record(events: readonly ConsentEvent[]) {
    this.events.push(...events);
  }
  async history(customerId: string) {
    return this.events.filter((e) => e.customerId === customerId);
  }
  async currentLegalVersion(code: string) {
    return code === 'privacy' ? 'privacy-v1' : null;
  }
}

/** "Hash" reversible para pruebas: el contenido no importa, sí que se verifique. */
const hasher: PasswordHasher = {
  hash: async (plain) => `h:${plain}`,
  verify: async (hash, plain) => hash === `h:${plain}`,
};

class SequentialRandom implements SecureRandom {
  private n = 0;
  opaqueToken() {
    this.n += 1;
    const token = `tok-${this.n}`;
    return { token, hash: this.hash(token) };
  }
  hash(token: string) {
    return `sha:${token}`;
  }
}

class CountingIds implements IdGenerator {
  private n = 0;
  next() {
    this.n += 1;
    return `0193a1b2-c3d4-7e5f-8a6b-${String(this.n).padStart(12, '0')}`;
  }
}

const settings: CustomerAuthSettings = {
  refreshTokenTtlMs: 30 * 86_400_000,
  emailVerificationTtlMs: 24 * 3_600_000,
  passwordResetTtlMs: 60 * 60_000,
  emailCooldownMs: 60_000,
  lockout: { maxFailedAttempts: 3, lockDurationMs: 15 * 60_000 },
  storefrontUrl: 'https://tienda.pe',
};

function setup() {
  const consents = new FakeConsents();
  const customers = new FakeCustomers(consents);
  const refreshTokens = new FakeRefreshTokens();
  const links = new FakeLinks();
  const attempts: Parameters<LoginAttemptLog['record']>[0][] = [];
  const log: LoginAttemptLog = { record: async (attempt) => void attempts.push(attempt) };
  const sent: NotificationRequest[] = [];
  let emailFails = false;
  // El Notifier nunca lanza: si el proveedor falla responde `failed`.
  const email: Notifier = {
    notify: async (request) => {
      if (emailFails) return { status: 'failed', logId: null };
      sent.push(request);
      return { status: 'sent', logId: `log-${sent.length}` };
    },
  };
  const clock = new FixedClock(NOW);
  const ids = new CountingIds();
  const random = new SequentialRandom();
  const issuer = {
    issue: jest.fn(async () => ({ token: 'jwt', expiresAt: new Date(NOW.getTime() + 900_000) })),
  };
  const sessions = new CustomerSessions(refreshTokens, issuer, random, settings, ids, clock);
  const accountLinks = new AccountLinks(links, email, random, settings, ids, clock);
  const linked: { customerId: string; email: string; at: Date }[] = [];
  let linkFails = false;
  const guestOrders = new GuestOrderLinking(
    {
      link: async (customerId, address, at) => {
        if (linkFails) throw new Error('db down');
        linked.push({ customerId, email: address, at });
        return linked.length === 1 ? 2 : 0;
      },
    },
    clock,
  );
  return {
    linked,
    failLink: () => (linkFails = true),
    customers,
    refreshTokens,
    links,
    consents,
    attempts,
    sent,
    clock,
    issuer,
    failEmail: () => (emailFails = true),
    register: new RegisterCustomerHandler(customers, consents, hasher, ids, clock, sessions, accountLinks),
    login: new LoginCustomerHandler(customers, log, hasher, settings, clock, sessions, guestOrders),
    refresh: new RefreshCustomerSessionHandler(customers, refreshTokens, random, clock, sessions),
    logout: new LogoutCustomerHandler(refreshTokens, random, clock),
    verify: new VerifyEmailHandler(customers, clock, accountLinks, guestOrders),
    resend: new ResendVerificationHandler(customers, accountLinks),
    forgot: new RequestPasswordResetHandler(customers, accountLinks),
    reset: new ResetPasswordHandler(customers, refreshTokens, hasher, clock, accountLinks, guestOrders),
    changePassword: new ChangePasswordHandler(customers, refreshTokens, hasher, clock, sessions),
    updateProfile: new UpdateProfileHandler(customers, clock),
    setConsent: new SetConsentHandler(customers, consents, ids, clock),
    profile: new GetProfileHandler(customers, consents),
  };
}

const registration: RegistrationInput = {
  email: 'Ana@Correo.pe',
  password: PASSWORD,
  firstName: 'Ana',
  lastName: 'Torres',
  phone: '987654321',
  acceptTerms: true,
  acceptPrivacy: true,
  marketingEmail: false,
};

async function registered(app: ReturnType<typeof setup>) {
  const result = await app.register.execute(new RegisterCustomerCommand(registration, CLIENT));
  if (!result.ok) throw result.error;
  return result.value;
}

const tokenFrom = (request: NotificationRequest) =>
  new URL(String(request.variables.link)).searchParams.get('token')!;

describe('registro', () => {
  it('crea la cuenta con consentimientos versionados, envía la verificación y abre sesión', async () => {
    const app = setup();
    const session = await registered(app);
    expect(session).toMatchObject({ accessToken: 'jwt', refreshToken: 'tok-2' });
    const customer = app.customers.rows.get(session.customerId)!;
    expect(customer).toMatchObject({
      email: 'ana@correo.pe',
      passwordHash: `h:${PASSWORD}`,
      phone: '+51987654321',
    });
    expect(
      app.consents.events.map((e) => [e.purpose, e.action, e.legalDocumentVersionId, e.channel, e.ip]),
    ).toEqual([
      ['terms', 'granted', null, 'web_registration', '190.0.0.1'],
      ['privacy', 'granted', 'privacy-v1', 'web_registration', '190.0.0.1'],
    ]);
    expect(app.sent).toHaveLength(1);
    expect(app.sent[0]).toMatchObject({
      template: 'email_verification',
      to: 'ana@correo.pe',
      customerId: session.customerId,
      sensitive: ['link'],
      variables: {
        firstName: 'Ana',
        link: 'https://tienda.pe/cuenta/verificar-correo?token=tok-1',
        hours: 24,
      },
    });
    expect(app.sent[0]!.idempotencyKey).toMatch(/^email_verification:/);
    expect(app.issuer.issue).toHaveBeenCalledWith({
      customerId: session.customerId,
      email: 'ana@correo.pe',
      emailVerified: false,
    });
  });

  it('registra aunque falle el correo (se puede reenviar)', async () => {
    const app = setup();
    app.failEmail();
    await registered(app);
    expect(app.links.rows).toHaveLength(1);
  });

  it.each([
    [{ email: 'malo' }, 'customers.invalid_email'],
    [{ acceptPrivacy: false }, 'customers.consent_required'],
    [{ password: 'Torres2026' }, 'customers.password_contains_personal_data'],
    [{ password: 'corta' }, 'customers.password_too_short'],
    [{ firstName: ' ' }, 'customers.invalid_name'],
  ])('rechaza %j', async (overrides, code) => {
    const app = setup();
    const result = await app.register.execute(
      new RegisterCustomerCommand({ ...registration, ...overrides }, CLIENT),
    );
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(app.customers.rows.size).toBe(0);
  });

  it('no permite dos cuentas con el mismo correo', async () => {
    const app = setup();
    await registered(app);
    expect(
      await app.register.execute(
        new RegisterCustomerCommand({ ...registration, email: ' ANA@correo.pe ' }, CLIENT),
      ),
    ).toMatchObject({ ok: false, error: { code: 'customers.email_taken' } });
  });

  it('guarda el consentimiento de marketing solo si lo marcó', async () => {
    const app = setup();
    await app.register.execute(
      new RegisterCustomerCommand({ ...registration, marketingEmail: true }, CLIENT),
    );
    expect(app.consents.events.map((e) => e.purpose)).toEqual(['terms', 'privacy', 'marketing_email']);
  });
});

describe('login, refresh y logout', () => {
  it('inicia sesión y registra el intento', async () => {
    const app = setup();
    await registered(app);
    const result = await app.login.execute(new LoginCustomerCommand('ANA@correo.pe', PASSWORD, CLIENT));
    expect(result).toMatchObject({ ok: true, value: { accessToken: 'jwt' } });
    expect(app.attempts.at(-1)).toMatchObject({ email: 'ana@correo.pe', succeeded: true, ip: '190.0.0.1' });
  });

  it('no revela si el correo existe y bloquea tras los intentos fallidos', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    expect(
      await app.login.execute(new LoginCustomerCommand('nadie@correo.pe', PASSWORD, CLIENT)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_credentials' },
    });
    expect(await app.login.execute(new LoginCustomerCommand('no es correo', PASSWORD, CLIENT))).toMatchObject(
      {
        ok: false,
        error: { code: 'customers.invalid_credentials' },
      },
    );
    expect(app.attempts.map((a) => a.reason)).toEqual(['unknown_email', 'unknown_email']);

    for (let i = 0; i < 3; i++) {
      expect(
        await app.login.execute(new LoginCustomerCommand('ana@correo.pe', 'otra cosa', CLIENT)),
      ).toMatchObject({
        ok: false,
        error: { code: 'customers.invalid_credentials' },
      });
    }
    expect(app.customers.rows.get(customerId)?.lockedUntil).not.toBeNull();
    expect(
      await app.login.execute(new LoginCustomerCommand('ana@correo.pe', PASSWORD, CLIENT)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.account_locked' },
    });
    expect(app.attempts.at(-1)?.reason).toBe('customers.account_locked');
  });

  it('rota el refresh token y detecta la reutilización', async () => {
    const app = setup();
    const first = await registered(app);
    const second = await app.refresh.execute(new RefreshCustomerSessionCommand(first.refreshToken, CLIENT));
    if (!second.ok) throw second.error;
    expect(second.value.refreshToken).not.toBe(first.refreshToken);

    expect(
      await app.refresh.execute(new RefreshCustomerSessionCommand(first.refreshToken, CLIENT)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.session_reused' },
    });
    expect(app.refreshTokens.active()).toHaveLength(0);
    expect(
      await app.refresh.execute(new RefreshCustomerSessionCommand(second.value.refreshToken, CLIENT)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_session' },
    });
  });

  it('rechaza tokens desconocidos, vacíos, vencidos, de cuentas inactivas o en carrera', async () => {
    const app = setup();
    const session = await registered(app);
    for (const token of ['', 'nope']) {
      expect(await app.refresh.execute(new RefreshCustomerSessionCommand(token, CLIENT))).toMatchObject({
        ok: false,
        error: { code: 'customers.invalid_session' },
      });
    }
    const [row] = app.refreshTokens.rows.values();
    app.refreshTokens.rows.set(row!.id, { ...row!, expiresAt: NOW });
    expect(
      await app.refresh.execute(new RefreshCustomerSessionCommand(session.refreshToken, CLIENT)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.session_expired' },
    });

    app.refreshTokens.rows.set(row!.id, { ...row!, expiresAt: new Date(NOW.getTime() + 1000) });
    app.refreshTokens.raceOnRotate = true;
    expect(
      await app.refresh.execute(new RefreshCustomerSessionCommand(session.refreshToken, CLIENT)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.session_reused' },
    });

    const other = await app.login.execute(new LoginCustomerCommand('ana@correo.pe', PASSWORD, CLIENT));
    if (!other.ok) throw other.error;
    app.customers.rows.set(session.customerId, {
      ...app.customers.rows.get(session.customerId)!,
      status: 'blocked',
    });
    expect(
      await app.refresh.execute(new RefreshCustomerSessionCommand(other.value.refreshToken, CLIENT)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_session' },
    });
    expect(app.refreshTokens.active()).toHaveLength(0);
  });

  it('logout revoca la familia y es idempotente', async () => {
    const app = setup();
    const session = await registered(app);
    await app.logout.execute(new LogoutCustomerCommand(undefined));
    await app.logout.execute(new LogoutCustomerCommand('nope'));
    await app.logout.execute(new LogoutCustomerCommand(session.refreshToken));
    await app.logout.execute(new LogoutCustomerCommand(session.refreshToken));
    expect([...app.refreshTokens.rows.values()].map((r) => r.revokedReason)).toEqual(['logout']);
  });
});

describe('verificación de correo', () => {
  it('verifica con el enlace una sola vez', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    const token = tokenFrom(app.sent[0]!);
    expect(await app.verify.execute(new VerifyEmailCommand(token))).toEqual({ ok: true, value: undefined });
    expect(app.customers.rows.get(customerId)?.emailVerifiedAt).toEqual(NOW);
    // Con el correo verificado, sus pedidos de invitado pasan a la cuenta.
    expect(app.linked).toEqual([{ customerId, email: 'ana@correo.pe', at: NOW }]);
    expect(await app.verify.execute(new VerifyEmailCommand(token))).toMatchObject({
      ok: false,
      error: { code: 'customers.link_expired' },
    });
    expect(await app.verify.execute(new VerifyEmailCommand('nope'))).toMatchObject({ ok: false });
    expect(await app.resend.execute(new ResendVerificationCommand(customerId))).toEqual({
      ok: true,
      value: { sent: false },
    });
  });

  it('el enlace no sirve si la cuenta ya no está activa o el correo cambió', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    const token = tokenFrom(app.sent[0]!);
    const row = app.customers.rows.get(customerId)!;
    app.customers.rows.set(customerId, { ...row, email: 'nuevo@correo.pe' });
    expect(await app.verify.execute(new VerifyEmailCommand(token))).toMatchObject({
      ok: false,
      error: { code: 'customers.verification_email_mismatch' },
    });
    app.customers.rows.set(customerId, { ...row, status: 'blocked' });
    expect(await app.verify.execute(new VerifyEmailCommand(token))).toMatchObject({
      ok: false,
      error: { code: 'customers.not_found' },
    });
  });

  it('reenvía respetando la espera mínima', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    expect(await app.resend.execute(new ResendVerificationCommand(customerId))).toMatchObject({
      ok: false,
      error: { code: 'customers.email_cooldown' },
    });
    app.clock.advanceMs(61_000);
    expect(await app.resend.execute(new ResendVerificationCommand(customerId))).toEqual({
      ok: true,
      value: { sent: true },
    });
    expect(app.sent).toHaveLength(2);
    expect(await app.resend.execute(new ResendVerificationCommand('nope'))).toMatchObject({ ok: false });
  });
});

describe('contraseña', () => {
  it('restablece con el enlace: verifica el correo, desbloquea y cierra todas las sesiones', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    await app.forgot.execute(new RequestPasswordResetCommand('ana@correo.pe', CLIENT));
    await app.forgot.execute(new RequestPasswordResetCommand('nadie@correo.pe', CLIENT));
    await app.forgot.execute(new RequestPasswordResetCommand('malo', CLIENT));
    expect(app.sent.map((m) => m.template)).toEqual(['email_verification', 'password_reset']);
    const token = tokenFrom(app.sent[1]!);
    expect(app.sent[1]!.variables.link).toContain('https://tienda.pe/cuenta/restablecer-contrasena?token=');

    expect(await app.reset.execute(new ResetPasswordCommand(token, 'corta'))).toMatchObject({
      ok: false,
      error: { code: 'customers.password_too_short' },
    });
    expect(await app.reset.execute(new ResetPasswordCommand(token, 'nueva clave segura'))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(app.customers.rows.get(customerId)).toMatchObject({
      passwordHash: 'h:nueva clave segura',
      emailVerifiedAt: NOW,
    });
    expect(app.refreshTokens.active()).toHaveLength(0);
    expect(app.linked.map((l) => l.customerId)).toEqual([customerId]);
    expect(await app.reset.execute(new ResetPasswordCommand(token, 'otra clave segura'))).toMatchObject({
      ok: false,
      error: { code: 'customers.link_expired' },
    });
    expect(await app.reset.execute(new ResetPasswordCommand('nope', 'otra clave segura'))).toMatchObject({
      ok: false,
    });
  });

  it('no envía otro enlace en ráfaga ni a cuentas inactivas', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    await app.forgot.execute(new RequestPasswordResetCommand('ana@correo.pe', CLIENT));
    await app.forgot.execute(new RequestPasswordResetCommand('ana@correo.pe', CLIENT));
    app.customers.rows.set(customerId, { ...app.customers.rows.get(customerId)!, status: 'blocked' });
    app.clock.advanceMs(120_000);
    await app.forgot.execute(new RequestPasswordResetCommand('ana@correo.pe', CLIENT));
    expect(app.sent).toHaveLength(2);
    const token = tokenFrom(app.sent[1]!);
    expect(await app.reset.execute(new ResetPasswordCommand(token, 'nueva clave segura'))).toMatchObject({
      ok: false,
      error: { code: 'customers.not_found' },
    });
  });

  it('cambia la contraseña con la actual y deja solo la sesión nueva', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    const change = (current: string, next: string) =>
      app.changePassword.execute(new ChangePasswordCommand(customerId, current, next, CLIENT));
    expect(await change('equivocada', 'nueva clave segura')).toMatchObject({
      ok: false,
      error: { code: 'customers.wrong_password' },
    });
    expect(await change(PASSWORD, 'corta')).toMatchObject({
      ok: false,
      error: { code: 'customers.password_too_short' },
    });
    expect(await change(PASSWORD, PASSWORD)).toMatchObject({
      ok: false,
      error: { code: 'customers.password_unchanged' },
    });
    expect(await change(PASSWORD, 'nueva clave segura')).toMatchObject({
      ok: true,
      value: { accessToken: 'jwt' },
    });
    expect(app.refreshTokens.active()).toHaveLength(1);
    expect(
      await app.changePassword.execute(new ChangePasswordCommand('nope', PASSWORD, 'x', CLIENT)),
    ).toMatchObject({ ok: false });
  });
});

describe('perfil y consentimientos', () => {
  it('muestra el perfil con sus consentimientos y lo actualiza con control de versión', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    const profile = await app.profile.execute(new GetProfileQuery(customerId));
    expect(profile).toMatchObject({
      ok: true,
      value: {
        email: 'ana@correo.pe',
        emailVerified: false,
        firstName: 'Ana',
        phone: '+51987654321',
        version: 0,
      },
    });
    if (!profile.ok) throw profile.error;
    expect(profile.value.consents.filter((c) => c.granted).map((c) => c.purpose)).toEqual([
      'terms',
      'privacy',
    ]);

    const patch = { document: { type: 'dni' as const, number: '12345678' } };
    expect(await app.updateProfile.execute(new UpdateProfileCommand(customerId, 0, patch))).toEqual({
      ok: true,
      value: { version: 1 },
    });
    expect(await app.updateProfile.execute(new UpdateProfileCommand(customerId, 0, patch))).toMatchObject({
      ok: false,
      error: { code: 'customers.version_mismatch' },
    });
    expect(await app.updateProfile.execute(new UpdateProfileCommand(customerId, 1, patch))).toEqual({
      ok: true,
      value: { version: 1 },
    });
    expect(app.customers.saves).toBe(1);
    expect(
      await app.updateProfile.execute(new UpdateProfileCommand(customerId, 1, { firstName: '' })),
    ).toMatchObject({ ok: false });
    expect(await app.updateProfile.execute(new UpdateProfileCommand('nope', 0, {}))).toMatchObject({
      ok: false,
    });
    expect(await app.profile.execute(new GetProfileQuery('nope'))).toMatchObject({
      ok: false,
      error: { code: 'customers.not_found' },
    });
  });

  it('otorga y retira el marketing como hechos nuevos, sin duplicar', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    const set = (granted: boolean) =>
      app.setConsent.execute(new SetConsentCommand(customerId, 'marketing_email', granted, CLIENT));
    expect(await set(true)).toMatchObject({ ok: true });
    await set(true);
    const revoked = await set(false);
    if (!revoked.ok) throw revoked.error;
    expect(revoked.value.find((c) => c.purpose === 'marketing_email')).toMatchObject({ granted: false });
    expect(
      app.consents.events.filter((e) => e.purpose === 'marketing_email').map((e) => [e.action, e.channel]),
    ).toEqual([
      ['granted', 'web_account'],
      ['revoked', 'web_account'],
    ]);
    expect(
      await app.setConsent.execute(new SetConsentCommand('nope', 'marketing_sms', true, CLIENT)),
    ).toMatchObject({ ok: false });
  });
});

describe('enlaces de los correos', () => {
  it('apuntan a la tienda con el token en la query', () => {
    expect(storefrontLink('https://tienda.pe/es', 'cuenta/x', 'abc')).toBe(
      'https://tienda.pe/es/cuenta/x?token=abc',
    );
    expect(storefrontLink('https://tienda.pe/', 'cuenta/x', 'a b')).toBe(
      'https://tienda.pe/cuenta/x?token=a+b',
    );
  });
});

describe('pedidos de invitado', () => {
  it('se vinculan en el login solo con el correo verificado; si falla, el login sigue', async () => {
    const app = setup();
    const { customerId } = await registered(app);
    const login = () => app.login.execute(new LoginCustomerCommand('ana@correo.pe', PASSWORD, CLIENT));
    expect((await login()).ok).toBe(true);
    expect(app.linked).toEqual([]);

    const row = app.customers.rows.get(customerId)!;
    app.customers.rows.set(customerId, { ...row, emailVerifiedAt: NOW });
    expect((await login()).ok).toBe(true);
    expect((await login()).ok).toBe(true);
    expect(app.linked).toHaveLength(2);

    app.failLink();
    expect((await login()).ok).toBe(true);
    expect(app.linked).toHaveLength(2);
  });
});

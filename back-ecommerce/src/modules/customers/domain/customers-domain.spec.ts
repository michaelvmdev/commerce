import { unwrap } from '@commerce/kernel';
import { currentConsents, registrationConsents } from './consent';
import { checkPasswordStrength, EmailAddress, PhoneNumber } from './contact';
import { Customer } from './customer';
import { OneTimeToken, RefreshToken } from './session';

const NOW = new Date('2026-12-13T15:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);

function register(overrides: Partial<Parameters<typeof Customer.register>[0]> = {}) {
  return unwrap(
    Customer.register({
      id: 'c1',
      email: unwrap(EmailAddress.create('Ana.Torres+promo@Gmail.com')),
      firstName: ' Ana  María ',
      lastName: 'Torres',
      passwordHash: 'hash',
      now: NOW,
      ...overrides,
    }),
  );
}

describe('correo, teléfono y contraseña', () => {
  it('normaliza el correo y detecta alias de Gmail', () => {
    const email = unwrap(EmailAddress.create('  Ana.Torres+promo@GoogleMail.com '));
    expect(email.value).toBe('ana.torres+promo@googlemail.com');
    expect(email.localPart).toBe('ana.torres+promo');
    expect(email.normalized).toBe('anatorres@gmail.com');
    expect(unwrap(EmailAddress.create('juan.perez+x@empresa.pe')).normalized).toBe('juan.perez@empresa.pe');
    expect(EmailAddress.create('no-es-correo')).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_email' },
    });
  });

  it('acepta celulares peruanos y E.164', () => {
    expect(unwrap(PhoneNumber.create('987 654 321')).value).toBe('+51987654321');
    expect(unwrap(PhoneNumber.create('+51 (987) 654-321')).value).toBe('+51987654321');
    expect(unwrap(PhoneNumber.create('+5491112345678')).value).toBe('+5491112345678');
    for (const bad of ['12345', '+51 1234', '0987654321', 'abc']) {
      expect(PhoneNumber.create(bad)).toMatchObject({
        ok: false,
        error: { code: 'customers.invalid_phone' },
      });
    }
  });

  it.each([
    ['corta', 'customers.password_too_short'],
    ['x'.repeat(129), 'customers.password_too_long'],
    ['Contraseña', 'customers.password_too_common'],
    ['aaaabbbb', 'customers.password_too_common'],
    ['torres-2026!', 'customers.password_contains_personal_data'],
  ])('rechaza la contraseña %j', (password, code) => {
    expect(checkPasswordStrength(password, ['ana', 'Torres'])).toMatchObject({ ok: false, error: { code } });
  });

  it('acepta una frase larga', () => {
    expect(checkPasswordStrength('lluvia en miraflores', ['ana', 'torres']).ok).toBe(true);
  });
});

describe('Customer', () => {
  it('se registra activo, sin verificar y con nombres normalizados', () => {
    const customer = register({ phone: '987654321' });
    expect(customer.snapshot()).toMatchObject({
      email: 'ana.torres+promo@gmail.com',
      emailNormalized: 'anatorres@gmail.com',
      emailVerifiedAt: null,
      firstName: 'Ana María',
      phone: '+51987654321',
      status: 'active',
      passwordUpdatedAt: NOW,
    });
    expect(customer.fullName).toBe('Ana María Torres');
    expect(customer.personalWords).toEqual(['ana.torres+promo', 'Ana', 'María', 'Torres']);
    expect(customer.pullDomainEvents().map((event) => event.eventType)).toEqual(['CustomerRegistered']);
  });

  it('valida nombres y teléfono al registrarse', () => {
    const email = unwrap(EmailAddress.create('a@b.pe'));
    const base = { id: 'c', email, passwordHash: 'h', now: NOW };
    expect(Customer.register({ ...base, firstName: ' ', lastName: 'X' })).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_name' },
    });
    expect(Customer.register({ ...base, firstName: 'A', lastName: 'B', phone: '123' })).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_phone' },
    });
    expect(
      unwrap(Customer.register({ ...base, firstName: 'A', lastName: 'B', phone: ' ' })).snapshot().phone,
    ).toBeNull();
  });

  it('bloquea tras 5 intentos fallidos y se desbloquea con un login correcto o una nueva contraseña', () => {
    const customer = register();
    for (let i = 0; i < 4; i++) customer.registerFailedLogin(NOW);
    expect(customer.ensureCanAuthenticate(NOW).ok).toBe(true);
    customer.registerFailedLogin(NOW);
    expect(customer.ensureCanAuthenticate(later(60_000))).toMatchObject({
      ok: false,
      error: { code: 'customers.account_locked' },
    });
    expect(customer.ensureCanAuthenticate(later(16 * 60_000)).ok).toBe(true);

    customer.registerFailedLogin(NOW, { maxFailedAttempts: 1, lockDurationMs: 1000 });
    customer.changePassword('nuevo', later(10));
    expect(customer.snapshot()).toMatchObject({
      passwordHash: 'nuevo',
      lockedUntil: null,
      failedAttempts: 0,
    });
    customer.registerSuccessfulLogin(later(20));
    expect(customer.snapshot().lastLoginAt).toEqual(later(20));
  });

  it('una cuenta bloqueada, anonimizada o sin contraseña no autentica (sin revelar por qué)', () => {
    for (const props of [
      { status: 'blocked' as const },
      { status: 'anonymized' as const },
      { passwordHash: null },
    ]) {
      const customer = Customer.restore({ ...register().snapshot(), ...props });
      expect(customer.ensureCanAuthenticate(NOW)).toMatchObject({
        ok: false,
        error: { code: 'customers.invalid_credentials' },
      });
      expect(customer.isActive).toBe(props.passwordHash === null);
    }
  });

  it('verifica el correo solo con un enlace del correo vigente', () => {
    const customer = register();
    expect(customer.verifyEmail('otro@correo.pe', NOW)).toMatchObject({
      ok: false,
      error: { code: 'customers.verification_email_mismatch' },
    });
    expect(customer.verifyEmail(customer.email, NOW).ok).toBe(true);
    expect(customer.verifyEmail(customer.email, later(5)).ok).toBe(true);
    expect(customer.isEmailVerified).toBe(true);
    expect(customer.snapshot().emailVerifiedAt).toEqual(NOW);
  });

  it('actualiza el perfil con documento peruano válido', () => {
    const customer = register();
    customer.pullDomainEvents();
    expect(
      customer.updateProfile(
        {
          lastName: 'Torres Díaz',
          phone: '+51 999 888 777',
          document: { type: 'dni', number: ' 12345678 ' },
        },
        NOW,
      ).ok,
    ).toBe(true);
    expect(customer.snapshot()).toMatchObject({
      firstName: 'Ana María',
      lastName: 'Torres Díaz',
      phone: '+51999888777',
      document: { type: 'dni', number: '12345678' },
    });
    expect(customer.updateProfile({ document: { type: 'ruc', number: '20131312955' } }, NOW).ok).toBe(true);
    expect(customer.updateProfile({ document: null, phone: null }, NOW).ok).toBe(true);
    expect(customer.snapshot()).toMatchObject({ document: null, phone: null });
    expect(customer.pullDomainEvents()).toHaveLength(3);

    expect(customer.updateProfile({}, NOW).ok).toBe(true);
    expect(customer.pullDomainEvents()).toHaveLength(0);
    expect(customer.updateProfile({ document: { type: 'dni', number: '123' } }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'dni.invalid_format' },
    });
    expect(customer.updateProfile({ firstName: '' }, NOW)).toMatchObject({ ok: false });
    expect(customer.updateProfile({ phone: '1' }, NOW)).toMatchObject({ ok: false });
  });
});

describe('sesiones y enlaces', () => {
  it('rota el refresh token dentro de su familia', () => {
    const token = RefreshToken.issue({
      id: 't1',
      customerId: 'c1',
      tokenHash: 'h1',
      familyId: 'f1',
      now: NOW,
      ttlMs: 1000,
      client: { ip: '1.1.1.1', userAgent: 'UA' },
    });
    expect(token.isExpired(later(999))).toBe(false);
    expect(token.isExpired(later(1000))).toBe(true);
    const next = token.rotate({
      id: 't2',
      tokenHash: 'h2',
      now: later(10),
      ttlMs: 1000,
      client: { ip: null, userAgent: null },
    });
    expect(token).toMatchObject({ isRevoked: true, revokedReason: 'rotated' });
    expect(next.snapshot()).toMatchObject({
      id: 't2',
      customerId: 'c1',
      familyId: 'f1',
      parentId: 't1',
      revokedAt: null,
    });
    expect(RefreshToken.restore(next.snapshot())).toMatchObject({
      id: 't2',
      customerId: 'c1',
      familyId: 'f1',
    });
  });

  it('un enlace se usa una sola vez y vence', () => {
    const link = OneTimeToken.issue({
      id: 'l1',
      customerId: 'c1',
      tokenHash: 'h',
      email: 'a@b.pe',
      now: NOW,
      ttlMs: 1000,
    });
    expect(link).toMatchObject({ customerId: 'c1', email: 'a@b.pe' });
    expect(link.consume(later(500)).ok).toBe(true);
    expect(link.consume(later(600))).toMatchObject({ ok: false, error: { code: 'customers.link_expired' } });
    const old = OneTimeToken.restore({ ...link.snapshot(), usedAt: null });
    expect(old.consume(later(1000))).toMatchObject({ ok: false });
  });
});

describe('consentimientos', () => {
  const event = (purpose: 'terms' | 'marketing_email', action: 'granted' | 'revoked', at: number) => ({
    id: `${purpose}-${at}`,
    customerId: 'c1',
    purpose,
    action,
    legalDocumentVersionId: null,
    channel: 'web',
    ip: null,
    userAgent: null,
    occurredAt: later(at),
  });

  it('el estado es el último hecho por finalidad', () => {
    const state = currentConsents([
      event('marketing_email', 'granted', 0),
      event('terms', 'granted', 0),
      event('marketing_email', 'revoked', 20),
      event('marketing_email', 'granted', 10),
    ]);
    expect(state.find((s) => s.purpose === 'terms')).toEqual({
      purpose: 'terms',
      granted: true,
      updatedAt: NOW,
    });
    expect(state.find((s) => s.purpose === 'marketing_email')).toEqual({
      purpose: 'marketing_email',
      granted: false,
      updatedAt: later(20),
    });
    expect(state.find((s) => s.purpose === 'marketing_sms')).toEqual({
      purpose: 'marketing_sms',
      granted: false,
      updatedAt: null,
    });
    expect(state.map((s) => s.purpose)).not.toContain('analytics_cookies');
  });

  it('al registrarse exige términos y privacidad; el marketing es opcional', () => {
    expect(registrationConsents({ acceptTerms: true, acceptPrivacy: true, marketingEmail: false })).toEqual({
      ok: true,
      value: ['terms', 'privacy'],
    });
    expect(registrationConsents({ acceptTerms: true, acceptPrivacy: true, marketingEmail: true })).toEqual({
      ok: true,
      value: ['terms', 'privacy', 'marketing_email'],
    });
    expect(
      registrationConsents({ acceptTerms: true, acceptPrivacy: false, marketingEmail: true }),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.consent_required' },
    });
  });
});

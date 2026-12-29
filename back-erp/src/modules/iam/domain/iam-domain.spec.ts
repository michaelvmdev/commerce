import { unwrap } from '@commerce/kernel';
import { EmailAddress } from './email-address';
import { checkPasswordStrength } from './password-policy';
import { hasAllPermissions, mergePermissions } from './permissions';
import { RefreshToken } from './refresh-token';
import { StaffUser } from './staff-user';

const NOW = new Date('2026-12-13T15:00:00Z');
const ADMIN_ID = '0193a1b2-c3d4-7e5f-8a6b-000000000001';
const USER_ID = '0193a1b2-c3d4-7e5f-8a6b-000000000002';

const email = (raw = 'Ana.Torres@Empresa.pe') => unwrap(EmailAddress.create(raw));

function newUser(roleCodes: string[] = ['sales']): StaffUser {
  return unwrap(
    StaffUser.create({
      id: USER_ID,
      email: email(),
      fullName: '  Ana   Torres ',
      temporaryPasswordHash: 'hash-temporal',
      roleCodes,
      createdBy: ADMIN_ID,
      now: NOW,
    }),
  );
}

const errorCode = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? null : result.error!.code;

describe('EmailAddress', () => {
  it('normaliza a minúsculas y sin espacios', () => {
    expect(email('  Ana.Torres@Empresa.PE ').value).toBe('ana.torres@empresa.pe');
    expect(email().localPart).toBe('ana.torres');
  });

  it.each(['sin-arroba', 'a@b', 'con espacio@x.pe', `${'a'.repeat(250)}@x.pe`])('rechaza %s', (raw) => {
    expect(errorCode(EmailAddress.create(raw))).toBe('iam.invalid_email');
  });

  it('compara por valor', () => {
    expect(email('a@x.pe').equals(email('A@X.PE'))).toBe(true);
  });
});

describe('política de contraseñas', () => {
  const context = { personalWords: ['ana.torres', 'Ana', 'Torres'] };

  it('acepta una frase larga sin datos personales', () => {
    expect(checkPasswordStrength('caballo correcto bateria grapa', context).ok).toBe(true);
  });

  it.each([
    ['corta1', 'iam.password_too_short'],
    ['x'.repeat(129), 'iam.password_too_long'],
    ['Password1234', 'iam.password_too_common'],
    ['abababababababab', 'iam.password_too_common'],
    ['mi clave es torres2026', 'iam.password_contains_personal_data'],
  ])('rechaza %s → %s', (password, code) => {
    expect(errorCode(checkPasswordStrength(password, context))).toBe(code);
  });

  it('ignora palabras personales de menos de 4 letras (darían falsos positivos)', () => {
    expect(checkPasswordStrength('una frase con ana adentro', context).ok).toBe(true);
  });
});

describe('permisos', () => {
  it('une los permisos de varios roles sin duplicados', () => {
    expect(
      mergePermissions([
        { permissions: ['erp:sales.read', 'erp:products.read'] },
        { permissions: ['erp:products.read'] },
      ]),
    ).toEqual(['erp:products.read', 'erp:sales.read']);
  });

  it('exige todos los permisos requeridos', () => {
    expect(hasAllPermissions(['a', 'b'], ['a'])).toBe(true);
    expect(hasAllPermissions(['a'], ['a', 'b'])).toBe(false);
    expect(hasAllPermissions([], [])).toBe(true);
  });
});

describe('StaffUser', () => {
  it('nace invitado, con contraseña temporal y nombre normalizado', () => {
    const user = newUser(['sales', 'sales', 'billing']);
    expect(user.status).toBe('invited');
    expect(user.fullName).toBe('Ana Torres');
    expect(user.roleCodes).toEqual(['billing', 'sales']);
    expect(user.snapshot().rolesAssignedBy).toBe(ADMIN_ID);
    expect(user.pendingSteps).toEqual(['password_change']);
    expect(user.version).toBe(0);
  });

  it('valida el nombre', () => {
    const result = StaffUser.create({
      id: USER_ID,
      email: email(),
      fullName: ' A ',
      temporaryPasswordHash: 'h',
      roleCodes: [],
      createdBy: null,
      now: NOW,
    });
    expect(errorCode(result)).toBe('iam.invalid_full_name');
  });

  it('exige 2FA a los administradores', () => {
    const admin = newUser(['admin']);
    expect(admin.pendingSteps).toEqual(['password_change', 'totp_enrollment']);
    admin.changePassword('hash-nuevo');
    expect(admin.status).toBe('active');
    expect(admin.pendingSteps).toEqual(['totp_enrollment']);
    unwrap(admin.startTotpEnrollment('secreto-cifrado'));
    expect(admin.pendingSteps).toEqual(['totp_enrollment']);
    unwrap(admin.confirmTotpEnrollment(NOW));
    expect(admin.isTotpEnabled).toBe(true);
    expect(admin.pendingSteps).toEqual([]);
  });

  it('no confirma 2FA sin iniciar ni la activa dos veces', () => {
    const user = newUser();
    expect(errorCode(user.confirmTotpEnrollment(NOW))).toBe('iam.totp_enrollment_not_started');
    unwrap(user.startTotpEnrollment('s1'));
    unwrap(user.confirmTotpEnrollment(NOW));
    expect(errorCode(user.startTotpEnrollment('s2'))).toBe('iam.totp_already_enabled');
    expect(errorCode(user.confirmTotpEnrollment(NOW))).toBe('iam.totp_already_enabled');
    expect(user.totpSecretEncrypted).toBe('s1');
  });

  it('bloquea tras 5 intentos fallidos durante 15 minutos', () => {
    const user = newUser();
    for (let i = 0; i < 4; i++) user.registerFailedLogin(NOW);
    expect(user.ensureCanAuthenticate(NOW).ok).toBe(true);
    expect(user.snapshot().failedAttempts).toBe(4);

    user.registerFailedLogin(NOW);
    const locked = user.ensureCanAuthenticate(NOW);
    expect(errorCode(locked)).toBe('iam.account_locked');
    expect(locked.ok ? null : locked.error.details).toEqual({ lockedUntil: '2026-12-13T15:15:00.000Z' });
    expect(user.snapshot().failedAttempts).toBe(0);

    expect(user.ensureCanAuthenticate(new Date('2026-12-13T15:15:00Z')).ok).toBe(true);
  });

  it('respeta una política de bloqueo distinta y el login exitoso reinicia el contador', () => {
    const user = newUser();
    user.registerFailedLogin(NOW, { maxFailedAttempts: 2, lockDurationMs: 1000 });
    user.registerSuccessfulLogin(NOW);
    expect(user.snapshot()).toMatchObject({ failedAttempts: 0, lockedUntil: null, lastLoginAt: NOW });
  });

  it.each(['suspended', 'deactivated'] as const)('no permite autenticar una cuenta %s', (status) => {
    const user = StaffUser.restore(USER_ID, { ...newUser().snapshot(), status });
    expect(errorCode(user.ensureCanAuthenticate(NOW))).toBe('iam.account_disabled');
  });

  it('cambia roles, pero nadie cambia los suyos', () => {
    const user = newUser(['sales']);
    const restored = StaffUser.restore(USER_ID, { ...user.snapshot(), rolesAssignedBy: null });
    unwrap(restored.assignRoles(['billing', 'sales', 'billing'], 'otro-admin'));
    expect(restored.roleCodes).toEqual(['billing', 'sales']);
    expect(restored.snapshot().rolesAssignedBy).toBe('otro-admin');
    expect(errorCode(user.assignRoles(['admin'], USER_ID))).toBe('iam.cannot_change_own_roles');
  });

  it('cambiar la contraseña de una cuenta suspendida no la reactiva', () => {
    const user = StaffUser.restore(USER_ID, { ...newUser().snapshot(), status: 'suspended' });
    user.changePassword('hash-nuevo');
    expect(user.status).toBe('suspended');
    expect(user.pendingSteps).toEqual([]);
  });

  it('suspende y reactiva, pero nadie su propia cuenta', () => {
    const user = newUser();
    expect(errorCode(user.suspend(USER_ID))).toBe('iam.cannot_change_own_account');
    expect(errorCode(user.reactivate(ADMIN_ID))).toBe('iam.account_not_suspended');
    unwrap(user.suspend(ADMIN_ID));
    expect(user.status).toBe('suspended');
    expect(errorCode(user.suspend(ADMIN_ID))).toBe('iam.account_already_disabled');
    expect(errorCode(user.ensureCanAuthenticate(NOW))).toBe('iam.account_disabled');
    expect(errorCode(user.resetPassword('otra', ADMIN_ID))).toBe('iam.account_disabled');
    expect(errorCode(user.reactivate(USER_ID))).toBe('iam.cannot_change_own_account');
    unwrap(user.reactivate(ADMIN_ID));
    expect(user.status).toBe('invited');

    user.changePassword('propia');
    unwrap(user.suspend(ADMIN_ID));
    unwrap(user.reactivate(ADMIN_ID));
    expect(user.status).toBe('active');
  });

  it('restablece la contraseña con una temporal y quita el bloqueo', () => {
    const user = newUser();
    user.changePassword('propia');
    for (let i = 0; i < 5; i++) user.registerFailedLogin(NOW);
    expect(errorCode(user.ensureCanAuthenticate(NOW))).toBe('iam.account_locked');
    expect(errorCode(user.resetPassword('temporal-2', USER_ID))).toBe('iam.cannot_change_own_account');
    unwrap(user.resetPassword('temporal-2', ADMIN_ID));
    expect(user.ensureCanAuthenticate(NOW).ok).toBe(true);
    expect(user.passwordHash).toBe('temporal-2');
    expect(user.pendingSteps).toEqual(['password_change']);
    expect(user.status).toBe('active');
  });

  it('se reconstruye sin compartir referencias con la persistencia', () => {
    const props = newUser().snapshot();
    const restored = StaffUser.restore(USER_ID, props);
    expect(restored.email.value).toBe('ana.torres@empresa.pe');
    expect(restored.passwordHash).toBe('hash-temporal');
    restored.snapshot().roleCodes.push('admin');
    expect(restored.roleCodes).toEqual(['sales']);
  });
});

describe('RefreshToken', () => {
  const client = { ip: '10.0.0.1', userAgent: 'jest' };
  const issue = () =>
    RefreshToken.issue({
      id: 'rt-1',
      userId: USER_ID,
      tokenHash: 'h1',
      familyId: 'fam-1',
      now: NOW,
      ttlMs: 60_000,
      client,
    });

  it('vence según su TTL', () => {
    const token = issue();
    expect(token.isExpired(new Date(NOW.getTime() + 59_999))).toBe(false);
    expect(token.isExpired(new Date(NOW.getTime() + 60_000))).toBe(true);
    expect(token.snapshot()).toMatchObject({ parentId: null, ip: '10.0.0.1', revokedAt: null });
  });

  it('al rotar se revoca y emite un hijo de la misma familia', () => {
    const token = issue();
    const later = new Date(NOW.getTime() + 1000);
    const next = token.rotate({ id: 'rt-2', tokenHash: 'h2', now: later, ttlMs: 60_000, client });
    expect(token.isRevoked).toBe(true);
    expect(token.revokedReason).toBe('rotated');
    expect(next.isRevoked).toBe(false);
    expect(next.familyId).toBe('fam-1');
    expect(next.userId).toBe(USER_ID);
    expect(next.snapshot()).toMatchObject({ parentId: 'rt-1', tokenHash: 'h2' });
    expect(RefreshToken.restore('rt-2', next.snapshot()).equals(next)).toBe(true);
  });
});

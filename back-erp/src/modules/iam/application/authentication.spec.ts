import { unwrap } from '@commerce/kernel';
import { createIamTestbed, type IamTestbed, VALID_TOTP_CODE } from '../../../../test/support/iam-fakes';
import { ChangePasswordCommand, ConfirmTotpEnrollmentCommand, StartTotpEnrollmentCommand } from './account';
import { LoginCommand, LogoutCommand, RefreshSessionCommand } from './authentication';
import { CreateStaffUserCommand } from './user-administration';

const client = { ip: '10.0.0.7', userAgent: 'jest' };
const PASSWORD = 'caballo correcto bateria grapa';

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? null : result.error!.code);

/** Crea un usuario y le pone una contraseña definitiva (sale de `invited`). */
async function activeUser(tb: IamTestbed, roles = ['sales'], email = 'ana@empresa.pe'): Promise<string> {
  const created = unwrap(
    await tb.createUser.execute(
      new CreateStaffUserCommand('0193a1b2-c3d4-7e5f-8a6b-0000000000aa', email, 'Ana Torres', roles),
    ),
  );
  unwrap(
    await tb.changePassword.execute(
      new ChangePasswordCommand(created.id, created.temporaryPassword, PASSWORD, client),
    ),
  );
  return created.id;
}

async function enableTotp(tb: IamTestbed, userId: string): Promise<void> {
  unwrap(await tb.startTotp.execute(new StartTotpEnrollmentCommand(userId)));
  unwrap(await tb.confirmTotp.execute(new ConfirmTotpEnrollmentCommand(userId, VALID_TOTP_CODE)));
}

const login = (tb: IamTestbed, password = PASSWORD, totpCode?: string, email = 'ana@empresa.pe') =>
  tb.login.execute(new LoginCommand(email, password, totpCode, client));

describe('LoginHandler', () => {
  let tb: IamTestbed;
  beforeEach(() => (tb = createIamTestbed()));

  it('abre una sesión con permisos de sus roles y registra el intento', async () => {
    const userId = await activeUser(tb, ['sales', 'billing']);
    const session = unwrap(await login(tb, PASSWORD, undefined, '  ANA@Empresa.pe '));

    expect(session.accessToken).toBe(`jwt-for-${userId}`);
    expect(session.pending).toEqual([]);
    expect(session.refreshTokenExpiresAt).toEqual(new Date('2026-12-20T15:00:00Z'));
    expect(tb.issuer.last).toEqual({
      userId,
      email: 'ana@empresa.pe',
      name: 'Ana Torres',
      amr: ['pwd'],
      pending: [],
      permissions: ['erp:billing.read', 'erp:products.read', 'erp:sales.read'],
    });
    expect(tb.attempts.attempts.at(-1)).toMatchObject({
      email: 'ana@empresa.pe',
      userId,
      succeeded: true,
      ip: '10.0.0.7',
    });
    expect((await tb.users.findById(userId))!.snapshot().lastLoginAt).toEqual(tb.clock.now());
  });

  it('un usuario recién creado entra con la contraseña temporal, pero con el cambio pendiente', async () => {
    const created = unwrap(
      await tb.createUser.execute(
        new CreateStaffUserCommand('0193a1b2-c3d4-7e5f-8a6b-0000000000aa', 'ana@empresa.pe', 'Ana Torres', [
          'admin',
        ]),
      ),
    );
    const session = unwrap(await login(tb, created.temporaryPassword));
    expect(session.pending).toEqual(['password_change', 'totp_enrollment']);
  });

  it('no revela si el correo existe y hace el mismo trabajo de hash', async () => {
    expect(codeOf(await login(tb, PASSWORD, undefined, 'nadie@empresa.pe'))).toBe('iam.invalid_credentials');
    expect(codeOf(await login(tb, PASSWORD, undefined, 'no-es-un-correo'))).toBe('iam.invalid_credentials');
    expect(tb.hasher.dummyVerifications).toBe(2);
    expect(tb.attempts.attempts.map((a) => [a.email, a.reason])).toEqual([
      ['nadie@empresa.pe', 'unknown_email'],
      ['no-es-un-correo', 'unknown_email'],
    ]);
  });

  it('bloquea la cuenta al llegar al máximo de intentos, incluso con la contraseña correcta', async () => {
    await activeUser(tb);
    for (let i = 0; i < 3; i++)
      expect(codeOf(await login(tb, 'otra cosa larga'))).toBe('iam.invalid_credentials');

    expect(codeOf(await login(tb))).toBe('iam.account_locked');
    expect(tb.attempts.reasons.slice(-4)).toEqual([
      'invalid_password',
      'invalid_password',
      'invalid_password',
      'iam.account_locked',
    ]);

    tb.clock.advanceMs(60_000);
    expect((await login(tb)).ok).toBe(true);
  });

  it('rechaza cuentas deshabilitadas', async () => {
    const userId = await activeUser(tb);
    const row = tb.users.rows.get(userId)!;
    tb.users.rows.set(userId, { ...row, status: 'suspended' });
    expect(codeOf(await login(tb))).toBe('iam.account_disabled');
  });

  describe('con 2FA activo', () => {
    let userId: string;
    beforeEach(async () => {
      userId = await activeUser(tb);
      await enableTotp(tb, userId);
    });

    it('pide el código sin contarlo como intento fallido', async () => {
      expect(codeOf(await login(tb))).toBe('iam.totp_required');
      expect(codeOf(await login(tb, PASSWORD, ''))).toBe('iam.totp_required');
      expect(tb.users.rows.get(userId)!.failedAttempts).toBe(0);
    });

    it('un código incorrecto cuenta como intento fallido', async () => {
      expect(codeOf(await login(tb, PASSWORD, '000000'))).toBe('iam.invalid_totp');
      expect(tb.users.rows.get(userId)!.failedAttempts).toBe(1);
    });

    it('con el código correcto entra y el token declara amr pwd + otp', async () => {
      unwrap(await login(tb, PASSWORD, VALID_TOTP_CODE));
      expect(tb.issuer.last!.amr).toEqual(['pwd', 'otp']);
    });
  });
});

describe('RefreshSessionHandler', () => {
  let tb: IamTestbed;
  let userId: string;
  beforeEach(async () => {
    tb = createIamTestbed();
    userId = await activeUser(tb);
  });

  const refresh = (token: string) => tb.refresh.execute(new RefreshSessionCommand(token, client));

  it('rota el refresh token dentro de la misma familia', async () => {
    const first = unwrap(await login(tb));
    tb.clock.advanceMs(1000);
    const second = unwrap(await refresh(first.refreshToken));

    expect(second.refreshToken).not.toBe(first.refreshToken);
    const old = (await tb.refreshTokens.findByHash(tb.random.hashRefreshToken(first.refreshToken)))!;
    const current = (await tb.refreshTokens.findByHash(tb.random.hashRefreshToken(second.refreshToken)))!;
    expect(old.revokedReason).toBe('rotated');
    expect(current.familyId).toBe(old.familyId);
    expect(current.snapshot().parentId).toBe(old.id);
  });

  it('detecta la reutilización de un token rotado y revoca toda la familia', async () => {
    const first = unwrap(await login(tb));
    const second = unwrap(await refresh(first.refreshToken));

    expect(codeOf(await refresh(first.refreshToken))).toBe('iam.refresh_token_reused');
    expect(codeOf(await refresh(second.refreshToken))).toBe('iam.invalid_refresh_token');
    const family = (await tb.refreshTokens.findByHash(tb.random.hashRefreshToken(first.refreshToken)))!
      .familyId;
    expect(tb.refreshTokens.active().filter((t) => t.familyId === family)).toEqual([]);
  });

  it('dos refresh simultáneos con el mismo token se tratan como reutilización', async () => {
    const first = unwrap(await login(tb));
    tb.refreshTokens.failNextRotation = true;
    expect(codeOf(await refresh(first.refreshToken))).toBe('iam.refresh_token_reused');
  });

  it('rechaza tokens desconocidos, cerrados o vencidos', async () => {
    expect(codeOf(await refresh('inventado'))).toBe('iam.invalid_refresh_token');

    const closed = unwrap(await login(tb));
    await tb.logout.execute(new LogoutCommand(closed.refreshToken));
    expect(codeOf(await refresh(closed.refreshToken))).toBe('iam.invalid_refresh_token');

    const old = unwrap(await login(tb));
    tb.clock.advanceMs(7 * 24 * 3_600_000);
    expect(codeOf(await refresh(old.refreshToken))).toBe('iam.refresh_token_expired');
  });

  it('cierra la sesión si la cuenta fue deshabilitada o eliminada', async () => {
    const session = unwrap(await login(tb));
    const row = tb.users.rows.get(userId)!;
    tb.users.rows.set(userId, { ...row, status: 'deactivated' });
    expect(codeOf(await refresh(session.refreshToken))).toBe('iam.account_disabled');
    const revoked = (await tb.refreshTokens.findByHash(tb.random.hashRefreshToken(session.refreshToken)))!;
    expect(revoked.revokedReason).toBe('account_disabled');

    tb.users.rows.set(userId, row);
    const other = unwrap(await login(tb));
    tb.users.rows.delete(userId);
    expect(codeOf(await refresh(other.refreshToken))).toBe('iam.invalid_refresh_token');
  });
});

describe('LogoutHandler', () => {
  it('revoca la familia y es idempotente', async () => {
    const tb = createIamTestbed();
    await activeUser(tb);
    const session = unwrap(await login(tb));

    await tb.logout.execute(new LogoutCommand(session.refreshToken));
    await tb.logout.execute(new LogoutCommand(session.refreshToken));
    await tb.logout.execute(new LogoutCommand('desconocido'));
    await tb.logout.execute(new LogoutCommand(undefined));

    const token = (await tb.refreshTokens.findByHash(tb.random.hashRefreshToken(session.refreshToken)))!;
    expect(token.revokedReason).toBe('logout');
  });
});

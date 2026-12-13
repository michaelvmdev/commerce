import { unwrap } from '@commerce/kernel';
import { createIamTestbed, type IamTestbed, VALID_TOTP_CODE } from '../../../../test/support/iam-fakes';
import {
  ChangePasswordCommand,
  ConfirmTotpEnrollmentCommand,
  GetCurrentUserQuery,
  StartTotpEnrollmentCommand,
} from './account';
import { LoginCommand } from './authentication';
import { CreateStaffUserCommand, type CreatedStaffUser } from './user-administration';

const client = { ip: null, userAgent: null };
const NEW_PASSWORD = 'caballo correcto bateria grapa';
const MISSING_ID = '0193a1b2-c3d4-7e5f-8a6b-999999999999';

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? null : result.error!.code);

describe('cuenta propia', () => {
  let tb: IamTestbed;
  let created: CreatedStaffUser;

  beforeEach(async () => {
    tb = createIamTestbed();
    created = unwrap(
      await tb.createUser.execute(
        new CreateStaffUserCommand('0193a1b2-c3d4-7e5f-8a6b-0000000000aa', 'ana@empresa.pe', 'Ana Torres', [
          'admin',
        ]),
      ),
    );
  });

  const change = (current: string, next: string, userId = created.id) =>
    tb.changePassword.execute(new ChangePasswordCommand(userId, current, next, client));

  describe('GetCurrentUserHandler', () => {
    it('devuelve perfil, permisos efectivos y pasos pendientes', async () => {
      expect(unwrap(await tb.currentUser.execute(new GetCurrentUserQuery(created.id)))).toEqual({
        id: created.id,
        email: 'ana@empresa.pe',
        fullName: 'Ana Torres',
        status: 'invited',
        roles: ['admin'],
        permissions: ['erp:settings.manage', 'erp:users.manage'],
        totpEnabled: false,
        pending: ['password_change', 'totp_enrollment'],
      });
    });

    it('404 si el usuario no existe', async () => {
      expect(codeOf(await tb.currentUser.execute(new GetCurrentUserQuery(MISSING_ID)))).toBe(
        'iam.user_not_found',
      );
    });
  });

  describe('ChangePasswordHandler', () => {
    it('cambia la contraseña, activa la cuenta y cierra las demás sesiones', async () => {
      const other = unwrap(
        await tb.login.execute(
          new LoginCommand('ana@empresa.pe', created.temporaryPassword, undefined, client),
        ),
      );

      const session = unwrap(await change(created.temporaryPassword, NEW_PASSWORD));
      expect(session.pending).toEqual(['totp_enrollment']);
      expect(tb.users.rows.get(created.id)).toMatchObject({ status: 'active', mustChangePassword: false });

      const oldToken = await tb.refreshTokens.findByHash(tb.random.hashRefreshToken(other.refreshToken));
      expect(oldToken!.revokedReason).toBe('password_changed');
      expect(tb.refreshTokens.active()).toHaveLength(1);
    });

    it.each([
      ['contraseña actual incorrecta', 'no es la temporal', NEW_PASSWORD, 'iam.wrong_current_password'],
      ['contraseña débil', 'TEMP', 'corta', 'iam.password_too_short'],
      ['con datos personales', 'TEMP', 'la clave de torres 2026', 'iam.password_contains_personal_data'],
      ['igual a la actual', 'TEMP', 'TEMP', 'iam.password_reused'],
    ])('rechaza: %s', async (_case, current, next, code) => {
      const resolve = (value: string) => (value === 'TEMP' ? created.temporaryPassword : value);
      expect(codeOf(await change(resolve(current), resolve(next)))).toBe(code);
      expect(tb.users.rows.get(created.id)!.mustChangePassword).toBe(true);
    });

    it('404 si el usuario no existe', async () => {
      expect(codeOf(await change('x', NEW_PASSWORD, MISSING_ID))).toBe('iam.user_not_found');
    });
  });

  describe('2FA', () => {
    const start = (userId = created.id) => tb.startTotp.execute(new StartTotpEnrollmentCommand(userId));
    const confirm = (code: string, userId = created.id) =>
      tb.confirmTotp.execute(new ConfirmTotpEnrollmentCommand(userId, code));

    it('inicia, confirma con un código válido y deja de estar pendiente', async () => {
      const enrollment = unwrap(await start());
      expect(enrollment).toEqual({
        secret: 'SECRET1',
        otpauthUri: 'otpauth://totp/ERP:ana@empresa.pe?secret=SECRET1',
      });
      expect(tb.users.rows.get(created.id)!.totpSecretEncrypted).toBe('enc:SECRET1');

      expect(codeOf(await confirm('000000'))).toBe('iam.invalid_totp');
      unwrap(await confirm(VALID_TOTP_CODE));
      expect(tb.users.rows.get(created.id)!.totpEnabledAt).toEqual(tb.clock.now());
    });

    it('reiniciar el enrolamiento reemplaza el secreto pendiente', async () => {
      unwrap(await start());
      unwrap(await start());
      expect(tb.users.rows.get(created.id)!.totpSecretEncrypted).toBe('enc:SECRET2');
    });

    it('no confirma sin iniciar ni reinicia con 2FA activo', async () => {
      expect(codeOf(await confirm(VALID_TOTP_CODE))).toBe('iam.totp_enrollment_not_started');
      unwrap(await start());
      unwrap(await confirm(VALID_TOTP_CODE));
      expect(codeOf(await start())).toBe('iam.totp_already_enabled');
      expect(codeOf(await confirm(VALID_TOTP_CODE))).toBe('iam.totp_already_enabled');
    });

    it('404 si el usuario no existe', async () => {
      expect(codeOf(await start(MISSING_ID))).toBe('iam.user_not_found');
      expect(codeOf(await confirm(VALID_TOTP_CODE, MISSING_ID))).toBe('iam.user_not_found');
    });
  });
});

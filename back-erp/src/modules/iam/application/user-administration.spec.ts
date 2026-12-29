import { unwrap } from '@commerce/kernel';
import { createIamTestbed, type IamTestbed } from '../../../../test/support/iam-fakes';
import { LoginCommand } from './authentication';
import {
  AssignRolesCommand,
  BootstrapAdminCommand,
  CreateStaffUserCommand,
  ReactivateStaffUserCommand,
  ResetStaffPasswordCommand,
  SuspendStaffUserCommand,
} from './user-administration';

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? null : result.error!.code);

describe('administración de usuarios', () => {
  let tb: IamTestbed;
  beforeEach(() => (tb = createIamTestbed()));

  const create = (email = 'luis@empresa.pe', roles = ['sales'], name = 'Luis Quispe') =>
    tb.createUser.execute(
      new CreateStaffUserCommand('0193a1b2-c3d4-7e5f-8a6b-0000000000aa', email, name, roles),
    );

  describe('BootstrapAdminHandler', () => {
    it('crea el primer admin con contraseña temporal, solo una vez', async () => {
      const admin = unwrap(
        await tb.bootstrapAdmin.execute(new BootstrapAdminCommand('Admin@Empresa.pe', 'Dueña')),
      );
      expect(admin).toEqual({
        id: expect.any(String),
        email: 'admin@empresa.pe',
        temporaryPassword: 'temporal-Xy7#kP2q',
      });
      expect(tb.users.rows.get(admin.id)).toMatchObject({
        roleCodes: ['admin'],
        rolesAssignedBy: null,
        status: 'invited',
        passwordHash: 'hashed:temporal-Xy7#kP2q',
      });

      const again = await tb.bootstrapAdmin.execute(new BootstrapAdminCommand('otro@empresa.pe', 'Otro'));
      expect(codeOf(again)).toBe('iam.already_bootstrapped');
    });
  });

  describe('CreateStaffUserHandler', () => {
    it('crea un usuario invitado que puede entrar con la contraseña temporal', async () => {
      const user = unwrap(await create());
      const session = unwrap(
        await tb.login.execute(
          new LoginCommand('luis@empresa.pe', user.temporaryPassword, undefined, {
            ip: null,
            userAgent: null,
          }),
        ),
      );
      expect(session.pending).toEqual(['password_change']);
    });

    it.each([
      ['correo inválido', () => create('no-es-correo'), 'iam.invalid_email'],
      ['rol inexistente', () => create('luis@empresa.pe', ['sales', 'pirata']), 'iam.unknown_role'],
      ['nombre inválido', () => create('luis@empresa.pe', ['sales'], 'L'), 'iam.invalid_full_name'],
    ])('rechaza: %s', async (_case, run, code) => {
      expect(codeOf(await run())).toBe(code);
      expect(tb.users.rows.size).toBe(0);
    });

    it('informa qué roles no existen', async () => {
      const result = await create('luis@empresa.pe', ['sales', 'pirata', 'ninja']);
      expect(result.ok ? null : result.error.details).toEqual({ roles: ['pirata', 'ninja'] });
    });

    it('no repite correos (sin importar mayúsculas)', async () => {
      unwrap(await create());
      expect(codeOf(await create('LUIS@empresa.pe'))).toBe('iam.email_taken');
    });
  });

  describe('AssignRolesHandler', () => {
    it('reemplaza los roles y cierra las sesiones del usuario', async () => {
      const admin = unwrap(
        await tb.bootstrapAdmin.execute(new BootstrapAdminCommand('admin@empresa.pe', 'Dueña')),
      );
      const user = unwrap(await create());
      await tb.login.execute(
        new LoginCommand('luis@empresa.pe', user.temporaryPassword, undefined, { ip: null, userAgent: null }),
      );

      unwrap(await tb.assignRoles.execute(new AssignRolesCommand(admin.id, user.id, ['billing'])));
      expect(tb.users.rows.get(user.id)).toMatchObject({ roleCodes: ['billing'], rolesAssignedBy: admin.id });
      expect(tb.refreshTokens.active()).toEqual([]);
    });

    it('valida usuario, roles y que nadie cambie los suyos', async () => {
      const admin = unwrap(
        await tb.bootstrapAdmin.execute(new BootstrapAdminCommand('admin@empresa.pe', 'Dueña')),
      );
      const user = unwrap(await create());
      const assign = (userId: string, roles: string[]) =>
        tb.assignRoles.execute(new AssignRolesCommand(admin.id, userId, roles));

      expect(codeOf(await assign('0193a1b2-c3d4-7e5f-8a6b-999999999999', ['sales']))).toBe(
        'iam.user_not_found',
      );
      expect(codeOf(await assign(user.id, ['pirata']))).toBe('iam.unknown_role');
      expect(codeOf(await assign(admin.id, ['sales']))).toBe('iam.cannot_change_own_roles');
      expect(tb.users.rows.get(admin.id)!.roleCodes).toEqual(['admin']);
    });
  });

  describe('suspender, reactivar y restablecer la contraseña', () => {
    const NOBODY = '0193a1b2-c3d4-7e5f-8a6b-999999999999';
    const loginAs = (password: string) =>
      tb.login.execute(
        new LoginCommand('luis@empresa.pe', password, undefined, { ip: null, userAgent: null }),
      );

    it('suspende cerrando las sesiones, impide entrar y reactiva', async () => {
      const admin = unwrap(
        await tb.bootstrapAdmin.execute(new BootstrapAdminCommand('admin@empresa.pe', 'Dueña')),
      );
      const user = unwrap(await create());
      unwrap(await loginAs(user.temporaryPassword));

      unwrap(await tb.suspendUser.execute(new SuspendStaffUserCommand(admin.id, user.id)));
      expect(tb.refreshTokens.active()).toEqual([]);
      expect(codeOf(await loginAs(user.temporaryPassword))).toBe('iam.account_disabled');
      expect(codeOf(await tb.resetPassword.execute(new ResetStaffPasswordCommand(admin.id, user.id)))).toBe(
        'iam.account_disabled',
      );

      unwrap(await tb.reactivateUser.execute(new ReactivateStaffUserCommand(admin.id, user.id)));
      expect(tb.users.rows.get(user.id)!.status).toBe('invited');
      unwrap(await loginAs(user.temporaryPassword));
    });

    it('restablece con una temporal que se muestra una vez y cierra las sesiones', async () => {
      const admin = unwrap(
        await tb.bootstrapAdmin.execute(new BootstrapAdminCommand('admin@empresa.pe', 'Dueña')),
      );
      const user = unwrap(await create());
      unwrap(await loginAs(user.temporaryPassword));
      const reset = unwrap(await tb.resetPassword.execute(new ResetStaffPasswordCommand(admin.id, user.id)));
      expect(reset).toEqual({ temporaryPassword: 'temporal-Xy7#kP2q' });
      expect(tb.refreshTokens.active()).toEqual([]);
      expect(tb.users.rows.get(user.id)).toMatchObject({ mustChangePassword: true, failedAttempts: 0 });
    });

    it('rechaza usuarios inexistentes y la propia cuenta', async () => {
      const admin = unwrap(
        await tb.bootstrapAdmin.execute(new BootstrapAdminCommand('admin@empresa.pe', 'Dueña')),
      );
      for (const run of [
        () => tb.suspendUser.execute(new SuspendStaffUserCommand(admin.id, NOBODY)),
        () => tb.reactivateUser.execute(new ReactivateStaffUserCommand(admin.id, NOBODY)),
        () => tb.resetPassword.execute(new ResetStaffPasswordCommand(admin.id, NOBODY)),
      ]) {
        expect(codeOf(await run())).toBe('iam.user_not_found');
      }
      expect(codeOf(await tb.suspendUser.execute(new SuspendStaffUserCommand(admin.id, admin.id)))).toBe(
        'iam.cannot_change_own_account',
      );
      expect(
        codeOf(await tb.reactivateUser.execute(new ReactivateStaffUserCommand(admin.id, admin.id))),
      ).toBe('iam.cannot_change_own_account');
      expect(codeOf(await tb.resetPassword.execute(new ResetStaffPasswordCommand(admin.id, admin.id)))).toBe(
        'iam.cannot_change_own_account',
      );
    });
  });
});

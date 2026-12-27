// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginForm } from './login-form';

const loginAction = vi.fn();
vi.mock('./actions', () => ({ loginAction: (...args: unknown[]) => loginAction(...args) }));

beforeEach(() => loginAction.mockReset());

async function fillCredentials(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Correo'), 'ana@empresa.pe');
  await user.type(screen.getByLabelText('Contraseña'), 'secreta');
  await user.click(screen.getByRole('button', { name: 'Ingresar' }));
}

describe('LoginForm', () => {
  it('valida en el navegador', async () => {
    const user = userEvent.setup();
    render(<LoginForm />);
    await user.click(screen.getByRole('button', { name: 'Ingresar' }));
    expect(await screen.findByText('Ingresa tu correo')).toBeInTheDocument();
    expect(screen.getByText('Ingresa tu contraseña')).toBeInTheDocument();
    expect(loginAction).not.toHaveBeenCalled();
  });

  it('pide el código cuando la cuenta tiene 2FA y lo reenvía con las credenciales', async () => {
    loginAction
      .mockResolvedValueOnce({ ok: false, code: 'iam.totp_required', message: '' })
      .mockResolvedValueOnce({ ok: false, code: 'iam.invalid_totp', message: 'El código no es válido' })
      .mockResolvedValueOnce({ ok: true, value: null });
    const user = userEvent.setup();
    render(<LoginForm next="/productos" />);
    await fillCredentials(user);
    const code = await screen.findByLabelText('Código de verificación');
    expect(loginAction).toHaveBeenLastCalledWith(
      { email: 'ana@empresa.pe', password: 'secreta', totpCode: undefined },
      '/productos',
    );

    expect(code).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect(await screen.findByText('Ingresa el código de 6 dígitos')).toBeInTheDocument();
    expect(loginAction).toHaveBeenCalledTimes(1);

    await user.type(code, '111111');
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect(await screen.findByText('El código no es válido')).toBeInTheDocument();
    expect(code).toHaveValue('');

    await user.type(code, '222222');
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    await waitFor(() =>
      expect(loginAction).toHaveBeenLastCalledWith(
        { email: 'ana@empresa.pe', password: 'secreta', totpCode: '222222' },
        '/productos',
      ),
    );
  });

  it('muestra el error y permite volver a otra cuenta', async () => {
    loginAction
      .mockResolvedValueOnce({ ok: false, code: 'iam.totp_required', message: '' })
      .mockResolvedValueOnce({
        ok: false,
        code: 'iam.invalid_credentials',
        message: 'Correo o contraseña incorrectos.',
      });
    const user = userEvent.setup();
    render(<LoginForm />);
    await fillCredentials(user);
    await user.click(await screen.findByRole('button', { name: 'Usar otra cuenta' }));
    expect(screen.queryByLabelText('Código de verificación')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ingresar' }));
    expect(await screen.findByText('Correo o contraseña incorrectos.')).toBeInTheDocument();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { problemResponse, sessionResponse } from '@/test/fixtures';
import { RedirectError, cookieJar } from '@/test/next-mocks';
import { resetRefreshCache } from '@/lib/server/refresh';

const jar = cookieJar();
vi.mock('next/headers', () => ({ cookies: async () => jar, headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  redirect: (location: string) => {
    throw new RedirectError(location);
  },
}));

const { changePasswordAction, confirmTotpAction, loginAction, logoutAction, startTotpAction } =
  await import('./actions');

function stubFetch(...responses: (Response | Error)[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const credentials = { email: ' ana@empresa.pe ', password: 'secreta' };

beforeEach(() => {
  jar.values.clear();
  resetRefreshCache();
});

describe('loginAction', () => {
  it('valida antes de llamar al ERP', async () => {
    const fetchMock = stubFetch();
    expect(await loginAction({ email: 'no', password: 'x' })).toEqual({
      ok: false,
      code: 'request.validation',
      message: 'Correo inválido',
    });
    expect(await loginAction({ ...credentials, totpCode: '12' })).toMatchObject({
      ok: false,
      message: 'El código tiene 6 dígitos',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('con éxito guarda la sesión y va a `next` (solo rutas internas)', async () => {
    const fetchMock = stubFetch(sessionResponse(), sessionResponse());
    await expect(loginAction({ ...credentials, totpCode: '' }, '/productos')).rejects.toMatchObject({
      location: '/productos',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      email: 'ana@empresa.pe',
      password: 'secreta',
    });
    expect(jar.values.get('bo_refresh')).toBe('refresh-2');
    await expect(loginAction(credentials, '//malo.pe')).rejects.toMatchObject({ location: '/' });
  });

  it('con un paso pendiente va a resolverlo', async () => {
    stubFetch(sessionResponse({ pending: ['totp_enrollment'] }));
    await expect(loginAction({ ...credentials, totpCode: '123456' }, '/productos')).rejects.toMatchObject({
      location: '/cuenta/2fa',
    });
  });

  it('devuelve el código del ERP con un mensaje en español', async () => {
    stubFetch(
      problemResponse(401, 'iam.totp_required'),
      problemResponse(423, 'iam.account_locked'),
      problemResponse(400, 'x.y', 'Detalle'),
    );
    expect(await loginAction(credentials)).toEqual({
      ok: false,
      code: 'iam.totp_required',
      message: 'Ingresa el código de 6 dígitos de tu app de autenticación.',
    });
    expect(await loginAction(credentials)).toMatchObject({
      code: 'iam.account_locked',
      message: expect.stringContaining('bloqueada'),
    });
    expect(await loginAction(credentials)).toMatchObject({ code: 'x.y', message: 'Detalle' });
  });
});

describe('logoutAction', () => {
  it('revoca en el ERP, borra las cookies y va al login', async () => {
    jar.values.set('bo_refresh', 'r1');
    jar.values.set('bo_csrf', 'c1');
    const fetchMock = stubFetch(new Response(null, { status: 204 }));
    await expect(logoutAction()).rejects.toMatchObject({ location: '/login' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://erp.test/api/v1/auth/logout');
    expect(jar.values.size).toBe(0);
  });

  it('sin sesión no llama al ERP', async () => {
    const fetchMock = stubFetch();
    await expect(logoutAction()).rejects.toMatchObject({ location: '/login' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('changePasswordAction', () => {
  const values = {
    currentPassword: 'temporal',
    newPassword: 'una-clave-larga',
    confirmPassword: 'una-clave-larga',
  };

  it('valida coincidencia y mínimo', async () => {
    expect(await changePasswordAction({ ...values, confirmPassword: 'otra' })).toMatchObject({
      message: 'Las contraseñas no coinciden',
    });
    expect(
      await changePasswordAction({ ...values, newPassword: 'corta', confirmPassword: 'corta' }),
    ).toMatchObject({
      message: 'Usa al menos 12 caracteres',
    });
    expect(await changePasswordAction({ ...values, currentPassword: 'una-clave-larga' })).toMatchObject({
      message: 'La nueva contraseña debe ser distinta de la actual',
    });
  });

  it('sin sesión va al login', async () => {
    await expect(changePasswordAction(values)).rejects.toMatchObject({ location: '/login' });
  });

  it('guarda la sesión nueva y sigue con el 2FA si falta', async () => {
    jar.values.set('bo_access', 'jwt');
    stubFetch(sessionResponse({ pending: ['totp_enrollment'] }), problemResponse(422, 'iam.password_reused'));
    await expect(changePasswordAction(values)).rejects.toMatchObject({ location: '/cuenta/2fa' });
    expect(await changePasswordAction(values)).toMatchObject({
      ok: false,
      message: 'Ya usaste esa contraseña. Elige otra.',
    });
  });
});

describe('2FA', () => {
  beforeEach(() => {
    jar.values.set('bo_access', 'jwt');
    jar.values.set('bo_refresh', 'r1');
    jar.values.set('bo_csrf', 'c1');
  });

  it('inicia la activación', async () => {
    stubFetch(
      Response.json({ secret: 'S', otpauthUri: 'otpauth://x' }),
      problemResponse(409, 'iam.totp_already_enabled'),
    );
    expect(await startTotpAction()).toEqual({ ok: true, value: { secret: 'S', otpauthUri: 'otpauth://x' } });
    expect(await startTotpAction()).toMatchObject({
      ok: false,
      message: 'El 2FA ya está activo en tu cuenta.',
    });
  });

  it('confirma y renueva la sesión para quitar el paso pendiente', async () => {
    const fetchMock = stubFetch(new Response(null, { status: 204 }), sessionResponse());
    await expect(confirmTotpAction({ code: ' 123456 ' })).rejects.toMatchObject({ location: '/' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://erp.test/api/v1/auth/totp/enrollment/confirm',
      'http://erp.test/api/v1/auth/refresh',
    ]);
    expect(jar.values.get('bo_csrf')).toBe('csrf-2');
  });

  it('código inválido o renovación fallida', async () => {
    expect(await confirmTotpAction({ code: 'abc' })).toMatchObject({ ok: false });
    stubFetch(problemResponse(422, 'iam.invalid_totp'));
    expect(await confirmTotpAction({ code: '123456' })).toMatchObject({ code: 'iam.invalid_totp' });
    stubFetch(new Response(null, { status: 204 }), problemResponse(401, 'iam.refresh_token_reused'));
    await expect(confirmTotpAction({ code: '123456' })).rejects.toMatchObject({ location: '/login' });
  });

  it('sin refresh guardado tras confirmar va al login', async () => {
    jar.values.delete('bo_refresh');
    stubFetch(new Response(null, { status: 204 }));
    await expect(confirmTotpAction({ code: '123456' })).rejects.toMatchObject({ location: '/login' });
  });
});

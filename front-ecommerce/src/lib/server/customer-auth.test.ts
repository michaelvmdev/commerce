import { beforeEach, describe, expect, it, vi } from 'vitest';
import { problemResponse, sessionResponse } from '@/test/fixtures';
import {
  customerChangePassword,
  customerLogin,
  customerLogout,
  customerRefresh,
  customerRegister,
  parseSetCookies,
  sessionFromResponse,
} from './customer-auth';
import { resetServerEnv } from './env';

const client = { ip: '190.1.1.1', userAgent: 'UA' };

beforeEach(() => resetServerEnv());

describe('parseSetCookies', () => {
  it('lee valor y vencimiento, decodifica y salta lo inválido', () => {
    const cookies = parseSetCookies([
      'a=1%202; Expires=Tue, 26 Jan 2027 10:00:00 GMT; HttpOnly',
      'b=%E0%A4%A; Path=/',
      '=x',
      'c=3; Expires=nunca',
    ]);
    expect(cookies.get('a')).toEqual({ value: '1 2', expires: new Date('2027-01-26T10:00:00Z') });
    expect(cookies.get('b')?.value).toBe('%E0%A4%A');
    expect(cookies.get('c')?.expires).toBeNull();
    expect(cookies.size).toBe(3);
  });
});

describe('sessionFromResponse', () => {
  it('exige token, vencimiento y las dos cookies', () => {
    const body = { accessToken: 'jwt', accessTokenExpiresAt: '2026-12-29T15:15:00.000Z' };
    const cookies = ['shop_refresh=r; Expires=Tue, 26 Jan 2027 10:00:00 GMT', 'shop_csrf=c'];
    expect(sessionFromResponse(body, cookies)).toEqual({
      accessToken: 'jwt',
      accessTokenExpiresAt: new Date('2026-12-29T15:15:00.000Z'),
      refreshToken: 'r',
      refreshTokenExpiresAt: new Date('2027-01-26T10:00:00Z'),
      csrfToken: 'c',
    });
    expect(sessionFromResponse({ ...body, accessTokenExpiresAt: 'x' }, cookies)).toBeNull();
    expect(sessionFromResponse({ accessTokenExpiresAt: body.accessTokenExpiresAt }, cookies)).toBeNull();
    expect(sessionFromResponse(body, ['shop_refresh=r'])).toBeNull();
    expect(sessionFromResponse(body, ['shop_refresh=', 'shop_csrf=c'])).toBeNull();
  });
});

describe('llamadas de sesión', () => {
  it('login manda el cuerpo con la IP firmada y arma la sesión', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(sessionResponse());
    vi.stubGlobal('fetch', fetchMock);
    const result = await customerLogin({ email: 'a@b.pe', password: 'x' }, client);
    expect(result.ok && result.value.refreshToken).toBe('refresh-2');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://store.test/api/v1/customers/auth/login');
    const headers = init?.headers as Record<string, string>;
    expect(headers['x-client-ip']).toBe('190.1.1.1');
    expect(headers['content-type']).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({ email: 'a@b.pe', password: 'x' });
  });

  it('registro, cambio de contraseña y renovación usan su ruta y credenciales', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => sessionResponse({}, undefined, 201));
    vi.stubGlobal('fetch', fetchMock);
    const input = {
      email: 'a@b.pe',
      password: 'x',
      firstName: 'A',
      lastName: 'B',
      acceptTerms: true,
      acceptPrivacy: true,
      marketingEmail: false,
    };
    expect((await customerRegister(input, client)).ok).toBe(true);
    expect((await customerChangePassword('jwt', { currentPassword: 'a', newPassword: 'b' }, client)).ok).toBe(
      true,
    );
    expect((await customerRefresh({ refreshToken: 'r 1', csrfToken: 'c1' }, client)).ok).toBe(true);
    const paths = fetchMock.mock.calls.map(([url]) => String(url).replace('http://store.test/api/v1', ''));
    expect(paths).toEqual(['/customers/auth/register', '/customers/me/password', '/customers/auth/refresh']);
    expect((fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>).authorization).toBe(
      'Bearer jwt',
    );
    const refreshHeaders = fetchMock.mock.calls[2]?.[1]?.headers as Record<string, string>;
    expect(refreshHeaders.cookie).toBe('shop_refresh=r%201; shop_csrf=c1');
    expect(refreshHeaders['x-csrf-token']).toBe('c1');
  });

  it('devuelve el Problem Details del backend o 503 si no hay sesión o no responde', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(problemResponse(401, 'customers.invalid_credentials')),
    );
    const rejected = await customerLogin({ email: 'a@b.pe', password: 'x' }, client);
    expect(!rejected.ok && rejected.problem.code).toBe('customers.invalid_credentials');

    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(sessionResponse({}, [])));
    const incomplete = await customerLogin({ email: 'a@b.pe', password: 'x' }, client);
    expect(!incomplete.ok && incomplete.problem.status).toBe(503);

    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('no json', { status: 200 })));
    expect((await customerLogin({ email: 'a@b.pe', password: 'x' }, client)).ok).toBe(false);

    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')));
    const down = await customerRefresh({ refreshToken: 'r', csrfToken: 'c' }, client);
    expect(!down.ok && down.problem.code).toBe('bff.upstream_unavailable');
  });

  it('el cierre de sesión no falla aunque el backend no responda', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await customerLogout({ refreshToken: 'r', csrfToken: 'c' }, client);
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/customers\/auth\/logout$/);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('x')));
    await expect(customerLogout({ refreshToken: 'r', csrfToken: 'c' }, client)).resolves.toBeUndefined();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ERP_SET_COOKIES, problemResponse, sessionResponse } from '@/test/fixtures';
import {
  erpChangePassword,
  erpConfirmTotp,
  erpLogin,
  erpLogout,
  erpRefresh,
  erpStartTotp,
  parseSetCookies,
  sessionFromResponse,
} from './erp-auth';
import { resetServerEnv } from './env';

const client = { ip: '190.1.2.3', userAgent: 'Vitest' };

function stubFetch(...responses: (Response | Error)[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sentHeaders(fetchMock: ReturnType<typeof stubFetch>, call = 0): Headers {
  return new Headers(fetchMock.mock.calls[call]?.[1]?.headers);
}

beforeEach(() => resetServerEnv());

describe('parseSetCookies', () => {
  it('lee valor decodificado y vencimiento', () => {
    const cookies = parseSetCookies([...ERP_SET_COOKIES, 'raro=%E0%A4%A; Path=/', 'sin-igual', '=vacio']);
    expect(cookies.get('erp_refresh')).toEqual({
      value: 'refresh-2',
      expires: new Date('2027-01-05T10:00:00Z'),
    });
    expect(cookies.get('raro')).toEqual({ value: '%E0%A4%A', expires: null });
    expect(cookies.size).toBe(3);
  });

  it('ignora una fecha inválida', () => {
    expect(parseSetCookies(['a=1; Expires=nunca']).get('a')?.expires).toBeNull();
  });
});

describe('sessionFromResponse', () => {
  const body = {
    accessToken: 'jwt',
    accessTokenExpiresAt: '2026-12-26T15:15:00.000Z',
    pending: ['totp_enrollment', 'x'],
  };

  it('arma la sesión con el cuerpo y las cookies del ERP', () => {
    expect(sessionFromResponse(body, ERP_SET_COOKIES)).toEqual({
      accessToken: 'jwt',
      accessTokenExpiresAt: new Date('2026-12-26T15:15:00.000Z'),
      refreshToken: 'refresh-2',
      refreshTokenExpiresAt: new Date('2027-01-05T10:00:00Z'),
      csrfToken: 'csrf-2',
      pending: ['totp_enrollment'],
    });
  });

  it.each([
    [{ ...body, accessToken: undefined }, ERP_SET_COOKIES],
    [{ ...body, accessTokenExpiresAt: 'ayer' }, ERP_SET_COOKIES],
    [body, [ERP_SET_COOKIES[0] ?? '']],
    [body, ['erp_refresh=; Path=/', ERP_SET_COOKIES[1] ?? '']],
  ])('sin datos completos no hay sesión (%#)', (input, cookies) => {
    expect(sessionFromResponse(input, cookies)).toBeNull();
  });

  it('sin `pending` en el cuerpo queda vacío', () => {
    expect(sessionFromResponse({ ...body, pending: undefined }, ERP_SET_COOKIES)?.pending).toEqual([]);
  });
});

describe('llamadas al iam del ERP', () => {
  it('login: POST con la IP del cliente firmada por el secreto del BFF', async () => {
    const fetchMock = stubFetch(sessionResponse({ pending: ['password_change'] }));
    const result = await erpLogin({ email: 'ana@empresa.pe', password: 'secreta' }, client);
    expect(result.ok && result.value.pending).toEqual(['password_change']);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://erp.test/api/v1/auth/login');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ email: 'ana@empresa.pe', password: 'secreta' });
    const headers = sentHeaders(fetchMock);
    expect(headers.get('x-client-ip')).toBe('190.1.2.3');
    expect(headers.get('x-bff-secret')).toBe('test-secret-with-at-least-32-characters');
    expect(headers.get('user-agent')).toBe('Vitest');
  });

  it('login: devuelve el Problem Details del ERP', async () => {
    stubFetch(problemResponse(401, 'iam.totp_required'));
    const result = await erpLogin({ email: 'a@b.pe', password: 'x' }, client);
    expect(result).toEqual({
      ok: false,
      problem: expect.objectContaining({ status: 401, code: 'iam.totp_required' }),
    });
  });

  it('ERP caído → 503 propio', async () => {
    stubFetch(new TypeError('fetch failed'));
    const result = await erpLogin({ email: 'a@b.pe', password: 'x' }, client);
    expect(result).toEqual({
      ok: false,
      problem: expect.objectContaining({ status: 503, code: 'bff.upstream_unavailable' }),
    });
  });

  it('respuesta sin cookies de sesión → 503', async () => {
    stubFetch(sessionResponse({}, []));
    const result = await erpLogin({ email: 'a@b.pe', password: 'x' }, client);
    expect(result.ok).toBe(false);
  });

  it('refresh: manda las cookies del ERP y el CSRF en la cabecera', async () => {
    const fetchMock = stubFetch(sessionResponse());
    const result = await erpRefresh({ refreshToken: 'r/1', csrfToken: 'c1' }, client);
    expect(result.ok).toBe(true);
    const headers = sentHeaders(fetchMock);
    expect(headers.get('cookie')).toBe('erp_refresh=r%2F1; erp_csrf=c1');
    expect(headers.get('x-csrf-token')).toBe('c1');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
  });

  it('cambio de contraseña con Bearer', async () => {
    const fetchMock = stubFetch(sessionResponse());
    await erpChangePassword('jwt', { currentPassword: 'a', newPassword: 'b'.repeat(12) }, client);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://erp.test/api/v1/auth/password');
    expect(sentHeaders(fetchMock).get('authorization')).toBe('Bearer jwt');
  });

  it('logout no falla aunque el ERP no responda', async () => {
    stubFetch(new Response(null, { status: 204 }), new TypeError('fetch failed'));
    await expect(erpLogout({ refreshToken: 'r', csrfToken: 'c' }, client)).resolves.toBeUndefined();
    await expect(erpLogout({ refreshToken: 'r', csrfToken: 'c' }, client)).resolves.toBeUndefined();
  });

  it('2FA: inicio y confirmación', async () => {
    const fetchMock = stubFetch(
      Response.json({ secret: 'ABC', otpauthUri: 'otpauth://totp/x', extra: 1 }),
      new Response(null, { status: 204 }),
      problemResponse(422, 'iam.invalid_totp'),
      problemResponse(409, 'iam.totp_already_enabled'),
      new TypeError('fetch failed'),
      new TypeError('fetch failed'),
    );
    expect(await erpStartTotp('jwt', client)).toEqual({
      ok: true,
      value: { secret: 'ABC', otpauthUri: 'otpauth://totp/x' },
    });
    expect(await erpConfirmTotp('jwt', '123456', client)).toEqual({ ok: true, value: null });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ code: '123456' });
    expect((await erpConfirmTotp('jwt', '000000', client)).ok).toBe(false);
    expect((await erpStartTotp('jwt', client)).ok).toBe(false);
    expect((await erpStartTotp('jwt', client)).ok).toBe(false);
    expect((await erpConfirmTotp('jwt', '1', client)).ok).toBe(false);
  });
});

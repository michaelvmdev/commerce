/** JWT sin firma válida (el BFF solo lee `exp`; lo verifica el backend). */
export function fakeJwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode(claims)}.firma`;
}

export function tokenExpiringIn(ms: number, now = Date.now()): string {
  return fakeJwt({ sub: 'user-1', exp: Math.floor((now + ms) / 1000) });
}

export const ERP_SET_COOKIES = [
  'erp_refresh=refresh-2; Path=/api/v1/auth; Expires=Tue, 05 Jan 2027 10:00:00 GMT; HttpOnly; SameSite=Strict',
  'erp_csrf=csrf-2; Path=/; Expires=Tue, 05 Jan 2027 10:00:00 GMT; SameSite=Strict',
];

export function sessionResponse(
  body: Record<string, unknown> = {},
  setCookies: readonly string[] = ERP_SET_COOKIES,
): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const cookie of setCookies) headers.append('set-cookie', cookie);
  return new Response(
    JSON.stringify({
      accessToken: tokenExpiringIn(15 * 60_000),
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2026-12-26T15:15:00.000Z',
      pending: [],
      ...body,
    }),
    { status: 200, headers },
  );
}

export function problemResponse(status: number, code: string, detail = 'Error'): Response {
  return new Response(JSON.stringify({ type: 'about:blank', status, code, title: 'Error', detail }), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });
}

/** JWT sin firma válida (el BFF solo lee `exp`; lo verifica el backend). */
export function fakeJwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}.firma`;
}

export function tokenExpiringIn(ms: number, now = Date.now()): string {
  return fakeJwt({ sub: 'customer-1', exp: Math.floor((now + ms) / 1000) });
}

export const SHOP_SET_COOKIES = [
  'shop_refresh=refresh-2; Path=/api/v1/customers/auth; Expires=Tue, 26 Jan 2027 10:00:00 GMT; HttpOnly; SameSite=Strict',
  'shop_csrf=csrf-2; Path=/; Expires=Tue, 26 Jan 2027 10:00:00 GMT; SameSite=Strict',
];

export function sessionResponse(
  body: Record<string, unknown> = {},
  setCookies: readonly string[] = SHOP_SET_COOKIES,
  status = 200,
): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const cookie of setCookies) headers.append('set-cookie', cookie);
  return new Response(
    JSON.stringify({
      accessToken: tokenExpiringIn(15 * 60_000),
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2026-12-29T15:15:00.000Z',
      customerId: 'customer-1',
      ...body,
    }),
    { status, headers },
  );
}

export function problemResponse(
  status: number,
  code: string,
  detail = 'Error',
  extra: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({ type: 'about:blank', status, code, title: 'Error', detail, ...extra }),
    {
      status,
      headers: { 'content-type': 'application/problem+json' },
    },
  );
}

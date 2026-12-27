import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetServerEnv } from './env';
import { forward, isForwardable, isSameOrigin, responseHeaders, targetUrl } from './forward';

const ORIGIN = 'http://localhost:3003';

function request(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
    ...(init.body === undefined ? {} : { body: init.body }),
  });
}

beforeEach(() => resetServerEnv());

describe('isForwardable', () => {
  it.each([
    ['erp', ['products'], 'GET', true],
    ['erp', ['approvals', 'requests', 'x', 'approve'], 'POST', true],
    ['erp', ['auth', 'me'], 'GET', true],
    ['erp', ['auth', 'login'], 'POST', false],
    ['erp', ['auth', 'me'], 'POST', false],
    ['erp', ['auth', 'me', 'x'], 'GET', false],
    ['erp', ['internal', 'cron', 'outbox'], 'POST', false],
    ['erp', ['integration', 'events'], 'POST', false],
    ['erp', ['stock-reservations'], 'POST', false],
    ['erp', ['.well-known', 'jwks.json'], 'GET', false],
    ['erp', ['health'], 'GET', false],
    ['erp', ['products', '..', 'auth'], 'GET', false],
    ['erp', [], 'GET', false],
    ['store', ['backoffice', 'orders'], 'GET', true],
    ['store', ['files', 'x'], 'GET', true],
    ['store', ['store', 'products'], 'GET', false],
    ['store', ['customers', 'me'], 'GET', false],
  ] as const)('%s %j %s → %s', (api, segments, method, expected) => {
    expect(isForwardable(api, segments, method)).toBe(expected);
  });
});

describe('isSameOrigin', () => {
  const check = (method: string, headers: Record<string, string>) =>
    isSameOrigin({ method, headers: new Headers(headers) }, ORIGIN);

  it('las lecturas no se revisan', () => {
    expect(check('GET', {})).toBe(true);
  });

  it('una escritura exige Origin del backoffice', () => {
    expect(check('POST', { origin: ORIGIN, 'sec-fetch-site': 'same-origin' })).toBe(true);
    expect(check('POST', { origin: ORIGIN })).toBe(true);
    expect(check('POST', {})).toBe(false);
    expect(check('DELETE', { origin: 'https://malo.pe' })).toBe(false);
    expect(check('PATCH', { origin: ORIGIN, 'sec-fetch-site': 'cross-site' })).toBe(false);
  });
});

describe('helpers', () => {
  it('codifica cada segmento', () => {
    expect(targetUrl('http://erp.test/api/v1', ['products', 'a b', 'ñ'], '?q=1')).toBe(
      'http://erp.test/api/v1/products/a%20b/%C3%B1?q=1',
    );
  });

  it('no devuelve cookies ni cabeceras de transporte y prohíbe el caché', () => {
    const headers = responseHeaders(
      new Headers({
        'set-cookie': 'x=1',
        'content-type': 'application/json',
        'content-length': '3',
        etag: '"v1"',
        'cache-control': 'public',
      }),
    );
    expect(headers.get('set-cookie')).toBeNull();
    expect(headers.get('content-length')).toBeNull();
    expect(headers.get('etag')).toBe('"v1"');
    expect(headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('forward', () => {
  it('reenvía con el Bearer de la cookie, la IP firmada y la consulta', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ items: [] }, { headers: { 'set-cookie': 'erp_refresh=x' } }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await forward(
      'erp',
      request('/api/erp/products?page=2', {
        headers: {
          cookie: 'bo_access=jwt',
          'x-forwarded-for': '190.1.1.1',
          'idempotency-key': 'k1',
          'x-otra': 'no',
        },
      }),
      ['products'],
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [] });
    expect(response.headers.get('set-cookie')).toBeNull();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://erp.test/api/v1/products?page=2');
    const sent = new Headers(init?.headers);
    expect(sent.get('authorization')).toBe('Bearer jwt');
    expect(sent.get('x-client-ip')).toBe('190.1.1.1');
    expect(sent.get('idempotency-key')).toBe('k1');
    expect(sent.get('x-otra')).toBeNull();
    expect(sent.get('cookie')).toBeNull();
    expect(init?.body).toBeUndefined();
  });

  it('pasa el cuerpo de una escritura y el error del backend tal cual', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('{"status":409,"code":"approvals.version_mismatch"}', {
        status: 409,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const response = await forward(
      'store',
      request('/api/store/backoffice/x', {
        method: 'POST',
        headers: { cookie: 'bo_access=jwt', origin: ORIGIN, 'content-type': 'application/json' },
        body: '{"a":1}',
      }),
      ['backoffice', 'x'],
    );
    expect(response.status).toBe(409);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://store.test/api/v1/backoffice/x');
    expect(new TextDecoder().decode(fetchMock.mock.calls[0]?.[1]?.body as ArrayBuffer)).toBe('{"a":1}');
  });

  it('rechaza rutas no permitidas, otro origen y falta de sesión sin llamar al backend', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    expect((await forward('erp', request('/api/erp/internal/x'), ['internal', 'x'])).status).toBe(404);
    const crossSite = request('/api/erp/products', {
      method: 'POST',
      headers: { cookie: 'bo_access=jwt', origin: 'https://malo.pe' },
    });
    const rejected = await forward('erp', crossSite, ['products']);
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toMatchObject({ code: 'bff.cross_origin' });
    expect((await forward('erp', request('/api/erp/products'), ['products'])).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('backend caído → 502', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')));
    const response = await forward(
      'store',
      request('/api/store/backoffice/x', { headers: { cookie: 'bo_access=jwt' } }),
      ['backoffice', 'x'],
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      code: 'bff.upstream_unavailable',
      detail: 'La tienda no respondió.',
    });
  });
});

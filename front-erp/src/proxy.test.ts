import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { problemResponse, sessionResponse, tokenExpiringIn } from '@/test/fixtures';
import { resetServerEnv } from './lib/server/env';
import { resetRefreshCache } from './lib/server/refresh';
import { proxy } from './proxy';

function request(path: string, cookies: Record<string, string> = {}, headers: Record<string, string> = {}) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  return new NextRequest(`http://localhost:3003${path}`, {
    headers: { ...headers, ...(cookie ? { cookie } : {}) },
  });
}

const fresh = () => tokenExpiringIn(10 * 60_000);
const stale = () => tokenExpiringIn(30_000);

beforeEach(() => {
  resetServerEnv();
  resetRefreshCache();
});

describe('proxy', () => {
  it('con sesión vigente deja pasar y saca del login', async () => {
    const vigente = { bo_access: fresh() };
    expect((await proxy(request('/productos', vigente))).headers.get('x-middleware-next')).toBe('1');
    const fromLogin = await proxy(request('/login', vigente));
    expect(fromLogin.status).toBe(307);
    expect(fromLogin.headers.get('location')).toBe('http://localhost:3003/');
  });

  it('sin sesión: el login se muestra y las páginas llevan a él con `next`', async () => {
    expect((await proxy(request('/login'))).headers.get('x-middleware-next')).toBe('1');
    const page = await proxy(request('/aprobaciones?scope=all'));
    expect(page.headers.get('location')).toBe(
      'http://localhost:3003/login?next=%2Faprobaciones%3Fscope%3Dall',
    );
    expect((await proxy(request('/'))).headers.get('location')).toBe('http://localhost:3003/login');
  });

  it('sin sesión, el BFF responde 401 y borra las cookies', async () => {
    const response = await proxy(request('/api/erp/products', { bo_access: stale() }));
    expect(response.status).toBe(401);
    expect(response.cookies.get('bo_access')?.value).toBe('');
  });

  it('una precarga no renueva', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const response = await proxy(
      request('/productos', { bo_refresh: 'r1', bo_csrf: 'c1' }, { 'next-router-prefetch': '1' }),
    );
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renueva el token por vencer y lo deja en la petición y en la respuesta', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(sessionResponse());
    vi.stubGlobal('fetch', fetchMock);
    const response = await proxy(
      request('/productos', { bo_access: stale(), bo_refresh: 'r1', bo_csrf: 'c1' }),
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://erp.test/api/v1/auth/refresh');
    expect(response.cookies.get('bo_refresh')?.value).toBe('refresh-2');
    expect(response.cookies.get('bo_csrf')?.value).toBe('csrf-2');
    expect(response.cookies.get('bo_access')?.httpOnly).toBe(true);
    // La cabecera reescrita de la petición lleva la cookie nueva a los Server Components.
    expect(
      response.headers.get('x-middleware-request-cookie') ??
        response.headers.get('x-middleware-override-headers'),
    ).toBeTruthy();
  });

  it('refresh rechazado → login', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(problemResponse(401, 'iam.refresh_token_reused')),
    );
    const response = await proxy(request('/productos', { bo_refresh: 'r1', bo_csrf: 'c1' }));
    expect(response.headers.get('location')).toBe('http://localhost:3003/login?next=%2Fproductos');
  });

  it('ERP caído: sigue con lo que hay', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')));
    const response = await proxy(request('/productos', { bo_refresh: 'r1', bo_csrf: 'c1' }));
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });
});

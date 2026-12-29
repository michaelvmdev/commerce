import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { problemResponse, sessionResponse, tokenExpiringIn } from '@/test/fixtures';
import { resetServerEnv } from './lib/server/env';
import { resetRefreshCache } from './lib/server/refresh';
import { isProtected, proxy } from './proxy';

function request(
  path: string,
  cookies: Record<string, string> = {},
  init: { headers?: Record<string, string>; method?: string } = {},
) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  return new NextRequest(`http://localhost:3000${path}`, {
    method: init.method ?? 'GET',
    headers: { ...init.headers, ...(cookie ? { cookie } : {}) },
  });
}

const fresh = () => tokenExpiringIn(10 * 60_000);
const stale = () => tokenExpiringIn(30_000);
const passes = (response: Response) => response.headers.get('x-middleware-next') === '1';

beforeEach(() => {
  resetServerEnv();
  resetRefreshCache();
});

describe('isProtected', () => {
  it('protege la cuenta salvo los enlaces de los correos', () => {
    expect(isProtected('/cuenta')).toBe(true);
    expect(isProtected('/cuenta/pedidos/1')).toBe(true);
    expect(isProtected('/cuenta/verificar-correo')).toBe(false);
    expect(isProtected('/cuenta/restablecer-contrasena')).toBe(false);
    expect(isProtected('/cuentas')).toBe(false);
    expect(isProtected('/productos')).toBe(false);
  });
});

describe('proxy', () => {
  it('la tienda es pública: sin sesión deja pasar salvo la cuenta', async () => {
    expect(passes(await proxy(request('/productos')))).toBe(true);
    const account = await proxy(request('/cuenta/pedidos?pagina=2'));
    expect(account.headers.get('location')).toBe(
      'http://localhost:3000/ingresar?next=%2Fcuenta%2Fpedidos%3Fpagina%3D2',
    );
  });

  it('con sesión vigente no renueva', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    expect(passes(await proxy(request('/cuenta', { sf_access: fresh() })))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un token vencido sin refresh se borra en las páginas públicas', async () => {
    const response = await proxy(request('/productos', { sf_access: stale() }));
    expect(passes(response)).toBe(true);
    expect(response.cookies.get('sf_access')?.value).toBe('');
  });

  it('una precarga no renueva', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const response = await proxy(
      request('/cuenta', { sf_refresh: 'r1', sf_csrf: 'c1' }, { headers: { 'next-router-prefetch': '1' } }),
    );
    expect(passes(response)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renueva el token por vencer y lo deja en la petición y en la respuesta', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(sessionResponse());
    vi.stubGlobal('fetch', fetchMock);
    const response = await proxy(
      request('/carrito', { sf_access: stale(), sf_refresh: 'r1', sf_csrf: 'c1' }),
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://store.test/api/v1/customers/auth/refresh');
    expect(response.cookies.get('sf_refresh')?.value).toBe('refresh-2');
    expect(response.cookies.get('sf_csrf')?.value).toBe('csrf-2');
    expect(response.cookies.get('sf_access')?.httpOnly).toBe(true);
    expect(
      response.headers.get('x-middleware-request-cookie') ??
        response.headers.get('x-middleware-override-headers'),
    ).toBeTruthy();
  });

  it('refresh rechazado: la cuenta va al login y lo público sigue sin sesión', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(problemResponse(401, 'customers.session_reused')),
    );
    const account = await proxy(request('/cuenta', { sf_refresh: 'r1', sf_csrf: 'c1' }));
    expect(account.headers.get('location')).toBe('http://localhost:3000/ingresar?next=%2Fcuenta');
    const page = await proxy(request('/productos', { sf_refresh: 'r1', sf_csrf: 'c1' }));
    expect(passes(page)).toBe(true);
    expect(page.cookies.get('sf_refresh')?.value).toBe('');
  });

  it('la tienda caída: sigue con lo que hay', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')));
    expect(passes(await proxy(request('/cuenta', { sf_refresh: 'r1', sf_csrf: 'c1' })))).toBe(true);
  });

  it('la baja en un clic (POST /baja) va al route handler', async () => {
    const response = await proxy(request('/baja?token=abc', {}, { method: 'POST' }));
    expect(response.headers.get('x-middleware-rewrite')).toBe('http://localhost:3000/api/baja?token=abc');
  });
});

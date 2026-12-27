import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RedirectError, cookieJar } from '@/test/next-mocks';
import { ApiError } from '../api/problem';

const jar = cookieJar();
vi.mock('next/headers', () => ({
  cookies: async () => jar,
  headers: async () => new Headers({ 'x-forwarded-for': '190.2.2.2', 'user-agent': 'UA' }),
}));
vi.mock('next/navigation', () => ({
  redirect: (location: string) => {
    throw new RedirectError(location);
  },
}));
vi.mock('react', async (original) => ({ ...(await original<typeof React>()), cache: <T>(fn: T) => fn }));

const { apiFetch, currentUser, withQuery } = await import('./backend');

beforeEach(() => {
  jar.values.clear();
  jar.values.set('bo_access', 'jwt');
});

describe('withQuery', () => {
  it('omite vacíos', () => {
    expect(withQuery('/p', { q: 'a', page: 2, x: undefined, y: null, z: '', ok: false })).toBe(
      '/p?q=a&page=2&ok=false',
    );
    expect(withQuery('/p')).toBe('/p');
  });
});

describe('apiFetch', () => {
  it('llama con Bearer, IP firmada y JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(
      await apiFetch('store', '/backoffice/x', {
        method: 'POST',
        body: '{}',
        headers: { 'idempotency-key': 'k' },
      }),
    ).toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://store.test/api/v1/backoffice/x');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer jwt');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('idempotency-key')).toBe('k');
    expect(headers.get('x-client-ip')).toBe('190.2.2.2');
  });

  it('204 → undefined; error → ApiError; 401 → login', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(Response.json({ code: 'x' }, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockRejectedValueOnce(new TypeError('fetch failed')),
    );
    expect(await apiFetch('erp', '/a')).toBeUndefined();
    await expect(apiFetch('erp', '/a')).rejects.toMatchObject({ status: 404, code: 'x' });
    await expect(apiFetch('erp', '/a')).rejects.toMatchObject({ location: '/login' });
    const down = await apiFetch('erp', '/a').catch((error: unknown) => error);
    expect(down).toBeInstanceOf(ApiError);
    expect(down).toMatchObject({ status: 502, message: 'El ERP no respondió' });
  });

  it('sin cookie va al login sin llamar', async () => {
    jar.values.clear();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiFetch('erp', '/a')).rejects.toMatchObject({ location: '/login' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('currentUser', () => {
  it('filtra los pasos pendientes desconocidos', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          id: 'u1',
          email: 'ana@empresa.pe',
          fullName: 'Ana Pérez',
          status: 'active',
          roles: ['admin'],
          permissions: ['erp:products.read'],
          totpEnabled: true,
          pending: ['totp_enrollment', 'otro'],
        }),
      ),
    );
    expect(await currentUser()).toEqual({
      id: 'u1',
      email: 'ana@empresa.pe',
      fullName: 'Ana Pérez',
      roles: ['admin'],
      permissions: ['erp:products.read'],
      totpEnabled: true,
      pending: ['totp_enrollment'],
    });
  });
});

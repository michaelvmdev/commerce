import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RedirectError, cookieJar } from '@/test/next-mocks';
import { problemResponse } from '@/test/fixtures';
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

const { currentCustomer, publicGet, requireCustomer, shopCall, shopFetch, withQuery } =
  await import('./shop');

const headersOf = (mock: ReturnType<typeof vi.fn<typeof fetch>>, call = 0) =>
  mock.mock.calls[call]?.[1]?.headers as Headers;

beforeEach(() => {
  jar.values.clear();
});

describe('withQuery', () => {
  it('omite vacíos y une las listas con coma', () => {
    expect(
      withQuery('/p', {
        q: 'a b',
        page: 2,
        x: undefined,
        y: null,
        z: '',
        ok: false,
        brand: ['a', 'b'],
        none: [],
      }),
    ).toBe('/p?q=a+b&page=2&ok=false&brand=a%2Cb');
    expect(withQuery('/p')).toBe('/p');
  });
});

describe('publicGet', () => {
  it('lee con la caché de datos de Next y sin cookies', async () => {
    jar.values.set('sf_access', 'jwt');
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await publicGet('/store/settings', { revalidate: 30, tags: ['content'] })).toEqual({ ok: 1 });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit & { next?: unknown };
    expect(init.next).toEqual({ revalidate: 30, tags: ['content'] });
    expect(JSON.stringify(init.headers)).not.toContain('jwt');
  });

  it('301 → ApiError con el slug nuevo; error → Problem Details; caído → 502', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ slug: 'nuevo' }, { status: 301 })),
    );
    await expect(publicGet('/store/products/viejo')).rejects.toMatchObject({
      problem: { status: 301, slug: 'nuevo' },
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('x', { status: 301 })));
    await expect(publicGet('/store/products/viejo')).rejects.toMatchObject({ problem: { slug: null } });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(problemResponse(404, 'catalog.product_not_found')),
    );
    await expect(publicGet('/store/products/x')).rejects.toMatchObject({
      status: 404,
      code: 'catalog.product_not_found',
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')));
    await expect(publicGet('/store/products')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('shopFetch y shopCall', () => {
  it('con sesión manda el Bearer y no el carrito', async () => {
    jar.values.set('sf_access', 'jwt');
    jar.values.set('sf_cart', 'cart-token');
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    await shopFetch('/store/cart', {
      method: 'POST',
      body: { a: 1 },
      idempotencyKey: 'k1',
      headers: { 'x-extra': '1' },
    });
    const headers = headersOf(fetchMock);
    expect(headers.get('authorization')).toBe('Bearer jwt');
    expect(headers.get('x-cart-token')).toBeNull();
    expect(headers.get('idempotency-key')).toBe('k1');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-client-ip')).toBe('190.2.2.2');
    expect(headers.get('x-extra')).toBe('1');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe('{"a":1}');
  });

  it('sin sesión manda el carrito de la cookie, o el que se pida', async () => {
    jar.values.set('sf_cart', 'cart-token');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await shopFetch('/store/cart')).toBeUndefined();
    await shopFetch('/store/orders/1', { cartToken: 'otro' });
    await shopFetch('/store/orders/1', { cartToken: null });
    expect(headersOf(fetchMock, 0).get('x-cart-token')).toBe('cart-token');
    expect(headersOf(fetchMock, 1).get('x-cart-token')).toBe('otro');
    expect(headersOf(fetchMock, 2).get('x-cart-token')).toBeNull();
    expect(headersOf(fetchMock, 0).get('authorization')).toBeNull();
  });

  it('auth none no manda la sesión; required sin sesión lleva al login', async () => {
    jar.values.set('sf_access', 'jwt');
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(''));
    vi.stubGlobal('fetch', fetchMock);
    expect(await shopFetch('/store/x', { auth: 'none' })).toBeUndefined();
    expect(headersOf(fetchMock).get('authorization')).toBeNull();
    jar.values.clear();
    await expect(shopFetch('/customers/me', { auth: 'required' })).rejects.toMatchObject({
      location: '/ingresar',
    });
  });

  it('shopFetch lanza el Problem Details y lleva al login con un 401 de la cuenta', async () => {
    jar.values.set('sf_access', 'jwt');
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => problemResponse(401, 'auth')),
    );
    await expect(shopFetch('/customers/me', { auth: 'required' })).rejects.toBeInstanceOf(RedirectError);
    await expect(shopFetch('/store/cart')).rejects.toMatchObject({ status: 401 });
  });

  it('shopCall devuelve el resultado sin lanzar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(problemResponse(422, 'cart.insufficient_stock', 'Sin stock')),
    );
    expect(await shopCall('/store/cart/items')).toEqual({
      ok: false,
      problem: expect.objectContaining({ status: 422, code: 'cart.insufficient_stock', detail: 'Sin stock' }),
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('x')));
    expect(await shopCall('/store/cart')).toMatchObject({ ok: false, problem: { status: 502 } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ a: 1 })));
    expect(await shopCall('/store/cart')).toEqual({ ok: true, value: { a: 1 } });
  });

  it('shopCall deja pasar la redirección al login', async () => {
    await expect(shopCall('/customers/me', { auth: 'required' })).rejects.toBeInstanceOf(RedirectError);
  });
});

describe('currentCustomer y requireCustomer', () => {
  it('sin sesión es null y la cuenta lleva al login con la vuelta', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    expect(await currentCustomer()).toBeNull();
    await expect(requireCustomer('/cuenta/pedidos')).rejects.toMatchObject({
      location: '/ingresar?next=%2Fcuenta%2Fpedidos',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('con sesión trae el perfil; si el backend lo rechaza es null', async () => {
    jar.values.set('sf_access', 'jwt');
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'c1', firstName: 'Ana' })),
    );
    expect(await requireCustomer('/cuenta')).toMatchObject({ firstName: 'Ana' });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(problemResponse(401, 'x')));
    expect(await currentCustomer()).toBeNull();
  });
});

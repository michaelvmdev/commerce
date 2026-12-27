// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { bffFetch } from './bff-fetch';
import { ApiError, messageOf, problemOf } from './problem';

describe('bffFetch', () => {
  it('lee JSON, texto, binario y 204', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ a: 1 }))
      .mockResolvedValueOnce(new Response('hola', { headers: { 'content-type': 'text/csv' } }))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'application/pdf' } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await bffFetch('/api/erp/x')).toEqual({ a: 1 });
    expect(await bffFetch('/api/erp/x')).toBe('hola');
    expect(await bffFetch<Blob>('/api/erp/x')).toBeInstanceOf(Blob);
    expect(await bffFetch('/api/erp/x', { method: 'DELETE' })).toBeUndefined();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: 'same-origin' });
  });

  it('un error es ApiError con el Problem Details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 'x.y', detail: 'Mal' }, { status: 409 })),
    );
    const error = await bffFetch('/api/erp/x').catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'x.y', message: 'Mal' });
  });

  it('un 401 manda al login con la página actual', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, pathname: '/productos', assign });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 })));
    await expect(bffFetch('/api/erp/x')).rejects.toBeInstanceOf(ApiError);
    expect(assign).toHaveBeenCalledWith('/login?next=%2Fproductos');
  });
});

describe('problemOf y messageOf', () => {
  it('sin cuerpo JSON usa el estado', async () => {
    expect(await problemOf(new Response('<html>', { status: 502, statusText: 'Bad Gateway' }))).toEqual({
      status: 502,
      title: 'Bad Gateway',
    });
    expect(await problemOf(new Response('[1]', { status: 500 }))).toEqual({ status: 500, title: 'Error' });
    expect(await problemOf(new Response(null, { status: 404 }))).toEqual({ status: 404, title: 'Error' });
  });

  it('mensajes', () => {
    expect(messageOf(new ApiError({ status: 500, title: 'Falló' }))).toBe('Falló');
    expect(new ApiError({ status: 418 }).message).toBe('Error 418');
    expect(messageOf(new Error('x'))).toBe('x');
    expect(messageOf('raro')).toBe('Ocurrió un error inesperado');
  });
});

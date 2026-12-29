import { describe, expect, it, vi } from 'vitest';
import { cookieJar } from '@/test/next-mocks';
import { failure, invalid, loginRequired, ok } from './action-result';

const jar = cookieJar();
vi.mock('next/headers', () => ({ cookies: async () => jar }));
const { keepCartToken, signedIn } = await import('./server/cart-cookie');

describe('resultados de las acciones', () => {
  it('usa el detalle del backend o un mensaje por estado', () => {
    expect(ok(1)).toEqual({ ok: true, data: 1 });
    expect(invalid('x')).toEqual({ ok: false, message: 'x' });
    expect(loginRequired()).toMatchObject({ loginRequired: true });
    expect(failure({ status: 401 })).toMatchObject({
      loginRequired: true,
      message: 'Inicia sesión para continuar.',
    });
    expect(failure({ status: 418 })).toEqual({ ok: false, message: 'Ocurrió un error. Intenta de nuevo.' });
    expect(failure({ status: 422, code: 'a', detail: ' ', details: { lines: [] } })).toEqual({
      ok: false,
      message: 'Ocurrió un error. Intenta de nuevo.',
      code: 'a',
      details: { lines: [] },
    });
  });

  it('guarda el token del carrito solo para invitados', async () => {
    await keepCartToken(null);
    await keepCartToken('t1');
    expect(jar.values.get('sf_cart')).toBe('t1');
    expect(await signedIn()).toBe(false);
    jar.values.set('sf_access', 'jwt');
    await keepCartToken('t2');
    expect(jar.values.get('sf_cart')).toBe('t1');
    expect(await signedIn()).toBe(true);
  });
});

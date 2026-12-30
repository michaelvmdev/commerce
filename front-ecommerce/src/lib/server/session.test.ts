import { describe, expect, it } from 'vitest';
import { cookieJar } from '@/test/next-mocks';
import { tokenExpiringIn } from '@/test/fixtures';
import {
  accessTokenExpiry,
  clearSession,
  guestOrderCredentials,
  hasSession,
  needsRefresh,
  readGuestOrders,
  readSession,
  rememberGuestOrder,
  safeNextPath,
  writeCartToken,
  writeSession,
} from './session';

const ORDER_A = '01a2b5ae-5c61-76af-bcb7-fadb0a8e782c';
const ORDER_B = '01a2b5ae-5c61-76af-bcb7-fadb0a8e782d';
const TOKEN = 'a'.repeat(43);

describe('cookies de sesión', () => {
  it('escribe, lee y borra la sesión y el carrito', () => {
    const jar = cookieJar();
    const expires = new Date('2027-01-01T00:00:00Z');
    writeSession(
      jar,
      {
        accessToken: 'jwt',
        accessTokenExpiresAt: expires,
        refreshToken: 'r',
        refreshTokenExpiresAt: null,
        csrfToken: 'c',
      },
      true,
    );
    writeCartToken(jar, TOKEN, false);
    expect(jar.set).toHaveBeenCalledWith(
      'sf_access',
      'jwt',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax', expires }),
    );
    expect(jar.set).toHaveBeenCalledWith(
      'sf_cart',
      TOKEN,
      expect.objectContaining({ maxAge: 2_592_000, secure: false }),
    );
    expect(readSession(jar)).toEqual({
      accessToken: 'jwt',
      refreshToken: 'r',
      csrfToken: 'c',
      cartToken: TOKEN,
    });
    expect(hasSession(readSession(jar))).toBe(true);
    clearSession(jar);
    expect(readSession(jar)).toEqual({
      accessToken: null,
      refreshToken: null,
      csrfToken: null,
      cartToken: TOKEN,
    });
    expect(hasSession(readSession(jar))).toBe(false);
  });

  it('una cookie vacía cuenta como ausente; con refresh hay sesión', () => {
    const jar = cookieJar({ sf_access: '', sf_refresh: 'r', sf_csrf: 'c' });
    expect(readSession(jar).accessToken).toBeNull();
    expect(hasSession(readSession(jar))).toBe(true);
  });
});

describe('pedidos de invitado', () => {
  it('recuerda el token de cada pedido, el último primero y sin repetir', () => {
    const jar = cookieJar();
    rememberGuestOrder(jar, { orderId: ORDER_A, cartToken: TOKEN }, false);
    rememberGuestOrder(jar, { orderId: ORDER_B, cartToken: 'b'.repeat(43) }, false);
    rememberGuestOrder(jar, { orderId: ORDER_A, cartToken: TOKEN }, false);
    expect(readGuestOrders(jar).map((order) => order.orderId)).toEqual([ORDER_A, ORDER_B]);
    expect(guestOrderCredentials(jar, ORDER_B)).toEqual({ cartToken: 'b'.repeat(43), orderToken: null });
    expect(guestOrderCredentials(jar, '01a2b5ae-5c61-76af-bcb7-000000000000')).toBeNull();
  });

  it('suma el enlace firmado al pedido que ya conocía (y sirve solo)', () => {
    const jar = cookieJar();
    const link = 'a1'.repeat(20);
    rememberGuestOrder(jar, { orderId: ORDER_A, cartToken: TOKEN }, false);
    rememberGuestOrder(jar, { orderId: ORDER_A, accessToken: link }, false);
    rememberGuestOrder(jar, { orderId: ORDER_B, accessToken: link }, false);
    expect(guestOrderCredentials(jar, ORDER_A)).toEqual({ cartToken: TOKEN, orderToken: link });
    expect(guestOrderCredentials(jar, ORDER_B)).toEqual({ cartToken: null, orderToken: link });
    expect(jar.set).toHaveBeenLastCalledWith(
      'sf_orders',
      expect.any(String),
      expect.objectContaining({ httpOnly: true, maxAge: 180 * 24 * 60 * 60 }),
    );
    expect(
      readGuestOrders(cookieJar({ sf_orders: JSON.stringify([{ orderId: ORDER_A, accessToken: 'corto' }]) })),
    ).toEqual([]);
  });

  it('ignora una cookie dañada o con datos inválidos', () => {
    expect(readGuestOrders(cookieJar({ sf_orders: '{' }))).toEqual([]);
    expect(readGuestOrders(cookieJar({ sf_orders: '{"a":1}' }))).toEqual([]);
    expect(
      readGuestOrders(
        cookieJar({
          sf_orders: JSON.stringify([
            { orderId: 'x', cartToken: TOKEN },
            { orderId: ORDER_A, cartToken: '<script>' },
            null,
          ]),
        }),
      ),
    ).toEqual([]);
  });

  it('guarda como máximo 10', () => {
    const jar = cookieJar();
    for (let i = 0; i < 12; i++) {
      rememberGuestOrder(
        jar,
        { orderId: `01a2b5ae-5c61-76af-bcb7-${String(i).padStart(12, '0')}`, cartToken: TOKEN },
        false,
      );
    }
    expect(readGuestOrders(jar)).toHaveLength(10);
  });
});

describe('vencimiento del token', () => {
  it('lee exp y pide renovar con menos de 2 minutos', () => {
    const now = Date.now();
    expect(accessTokenExpiry(tokenExpiringIn(60_000, now))).toBeGreaterThan(now);
    expect(needsRefresh(tokenExpiringIn(10 * 60_000, now), now)).toBe(false);
    expect(needsRefresh(tokenExpiringIn(60_000, now), now)).toBe(true);
    expect(needsRefresh(null, now)).toBe(true);
    expect(needsRefresh('no-es-un-jwt', now)).toBe(true);
    expect(accessTokenExpiry('a.@@@.c')).toBeNull();
    expect(accessTokenExpiry(`a.${Buffer.from('"x"').toString('base64url')}.c`)).toBeNull();
  });
});

describe('safeNextPath', () => {
  it('solo acepta rutas internas que no sean el login', () => {
    expect(safeNextPath('/cuenta/pedidos?pagina=2')).toBe('/cuenta/pedidos?pagina=2');
    expect(safeNextPath('/checkout', '/')).toBe('/checkout');
    for (const bad of [
      '//evil.com',
      'https://evil.com',
      '/\\evil',
      '/ingresar',
      '/registro?x=1',
      '/api/session',
      3,
    ]) {
      expect(safeNextPath(bad)).toBe('/cuenta');
    }
  });
});

import { type AppConfig } from '../../../config/app-config';
import { requesterFingerprint, StoreOrderRequesters } from './http/order-requester';
import { HmacOrderAccessLinks } from './order-access-links';

const configWith = (tokenSecret: string | null): AppConfig =>
  ({ customerAuth: { tokenSecret } }) as unknown as AppConfig;

const ORDER = '01a2c05d-6831-72ba-8cbe-5ad12ace9c0e';
const OTHER = '01a2c05d-6831-72ba-8cbe-5ad12ace9c0f';

describe('HmacOrderAccessLinks', () => {
  const links = new HmacOrderAccessLinks(configWith('x'.repeat(40)));

  it('firma el pedido y verifica solo ese pedido con ese secreto', () => {
    const token = links.token(ORDER)!;
    expect(links.enabled).toBe(true);
    expect(token).toMatch(/^[0-9a-f]{40}$/);
    expect(links.token(ORDER)).toBe(token);
    expect(links.verify(ORDER, token)).toBe(true);
    expect(links.verify(OTHER, token)).toBe(false);
    expect(links.verify(ORDER, token.toUpperCase())).toBe(false);
    expect(links.verify(ORDER, token.slice(0, 39))).toBe(false);
    expect(new HmacOrderAccessLinks(configWith('y'.repeat(40))).verify(ORDER, token)).toBe(false);
  });

  it('sin secreto no firma ni verifica', () => {
    const none = new HmacOrderAccessLinks(configWith(null));
    expect(none.enabled).toBe(false);
    expect(none.token(ORDER)).toBeNull();
    expect(none.verify(ORDER, 'a'.repeat(40))).toBe(false);
  });
});

describe('StoreOrderRequesters', () => {
  const links = new HmacOrderAccessLinks(configWith('x'.repeat(40)));
  const requesters = new StoreOrderRequesters(links);
  const token = links.token(ORDER)!;
  const customer = { customerId: 'c-1' } as Parameters<StoreOrderRequesters['of']>[0];

  it('el enlace firmado válido gana; si no, la sesión o el token del carrito', () => {
    expect(requesters.of(null, ORDER, undefined, ` ${token} `)).toEqual({
      kind: 'guest_link',
      orderId: ORDER,
      customerId: null,
    });
    expect(requesters.of(customer, ORDER, undefined, token)).toEqual({
      kind: 'guest_link',
      orderId: ORDER,
      customerId: 'c-1',
    });
    expect(requesters.of(null, OTHER, 'cart', token)).toEqual({ kind: 'guest', cartToken: 'cart' });
    expect(requesters.of(customer, OTHER, 'cart', token)).toEqual({ kind: 'customer', customerId: 'c-1' });
    expect(requesters.of(null, ORDER, '  ', undefined)).toEqual({ kind: 'guest', cartToken: null });
  });

  it('huella distinta por tipo de solicitante', () => {
    const hash = (value: string) => `h(${value})`;
    expect(requesterFingerprint({ kind: 'customer', customerId: 'c' }, hash)).toBe('customer:c');
    expect(requesterFingerprint({ kind: 'guest_link', orderId: ORDER, customerId: null }, hash)).toBe(
      `guest_link:${ORDER}`,
    );
    expect(requesterFingerprint({ kind: 'guest', cartToken: 't' }, hash)).toBe('guest:h(t)');
    expect(requesterFingerprint({ kind: 'guest', cartToken: null }, hash)).toBe('guest:h()');
    expect(requesterFingerprint({ kind: 'staff', staffId: 's' }, hash)).toBe('staff:s');
  });
});

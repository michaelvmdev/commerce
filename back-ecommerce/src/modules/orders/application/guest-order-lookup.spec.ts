import { GuestOrderLookupHandler, LookupGuestOrderQuery } from './guest-order-lookup';
import { type GuestOrderLookup, type GuestOrderMatch, type OrderAccessLinks } from './ports';

const ORDER_ID = '01a2c05d-6831-72ba-8cbe-5ad12ace9c0e';

function handler(match: GuestOrderMatch | null, enabled = true) {
  const lookup: GuestOrderLookup = { byNumber: (number) => Promise.resolve(number === 10023 ? match : null) };
  const links: OrderAccessLinks = {
    enabled,
    token: (orderId) => (enabled ? `signed-${orderId}` : null),
    verify: () => false,
  };
  return new GuestOrderLookupHandler(lookup, links);
}

const guest: GuestOrderMatch = { id: ORDER_ID, email: 'ana.torres@cliente.pe', customerId: null };

describe('GuestOrderLookupHandler', () => {
  it('da el enlace firmado si el número y el correo coinciden (sin distinguir mayúsculas ni espacios)', async () => {
    const result = await handler(guest).execute(new LookupGuestOrderQuery(10023, '  Ana.Torres@Cliente.PE '));
    expect(result).toEqual({ ok: true, value: { orderId: ORDER_ID, accessToken: `signed-${ORDER_ID}` } });
  });

  it('responde igual si el número no existe o el correo no coincide (no revela pedidos)', async () => {
    for (const query of [
      new LookupGuestOrderQuery(99999, 'ana.torres@cliente.pe'),
      new LookupGuestOrderQuery(10023, 'otra@cliente.pe'),
    ]) {
      const result = await handler(guest).execute(query);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('orders.lookup_not_found');
    }
  });

  it('pide iniciar sesión si el pedido ya está en una cuenta', async () => {
    const result = await handler({ ...guest, customerId: 'c-1' }).execute(
      new LookupGuestOrderQuery(10023, 'ana.torres@cliente.pe'),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('orders.lookup_account_order');
  });

  it('sin enlaces firmados (sin secreto) no puede dar acceso', async () => {
    const result = await handler(guest, false).execute(
      new LookupGuestOrderQuery(10023, 'ana.torres@cliente.pe'),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('orders.lookup_unavailable');
  });
});

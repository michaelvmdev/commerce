import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/problem';
import { order } from '@/test/cart-fixtures';
import { cookieJar, RedirectError } from '@/test/next-mocks';

const jar = cookieJar();
vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new RedirectError('404');
  },
}));
vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn(), shopFetch: vi.fn(), publicGet: vi.fn() }));

const { publicGet, shopCall, shopFetch } = await import('@/lib/server/shop');
const { loadOrder, loadOrderTracking, orderAccess } = await import('./orders');
const { cancelOrder, lookupOrder, payOrder } = await import('./actions');
const { paymentSetup } = await import('@/features/payments/payments');

const ID = order().id;
const KEY = '01a2c04f-160c-716b-a628-4404f824ed00';
const LINK = 'c0ffee'.repeat(6) + 'beef';

beforeEach(() => {
  jar.values.clear();
  vi.mocked(shopCall).mockReset();
  vi.mocked(shopFetch).mockReset();
});

describe('acceso al pedido', () => {
  it('con sesión usa el JWT; sin sesión, el token guardado del invitado', async () => {
    expect(await orderAccess('x')).toBeNull();
    expect(await orderAccess(ID)).toBeNull();
    jar.values.set('sf_orders', JSON.stringify([{ orderId: ID, cartToken: 'guest-cart-token-0001' }]));
    expect(await orderAccess(ID)).toEqual({ cartToken: 'guest-cart-token-0001', orderToken: null });
    jar.values.set('sf_access', 'jwt');
    expect(await orderAccess(ID)).toEqual({ cartToken: null, orderToken: null });
    // El enlace firmado viaja también con sesión (un pedido de invitado abierto desde el correo).
    jar.values.set('sf_orders', JSON.stringify([{ orderId: ID, accessToken: LINK }]));
    expect(await orderAccess(ID)).toEqual({ cartToken: null, orderToken: LINK });
    jar.values.delete('sf_access');
    expect(await orderAccess(ID)).toEqual({ cartToken: null, orderToken: LINK });
  });

  it('404 sin acceso o si el backend no lo encuentra', async () => {
    await expect(loadOrder(ID)).rejects.toMatchObject({ location: '404' });
    jar.values.set('sf_access', 'jwt');
    vi.mocked(shopFetch).mockResolvedValueOnce(order());
    expect((await loadOrder(ID)).number).toBe(10002);
    expect(shopFetch).toHaveBeenCalledWith(`/store/orders/${ID}`, { cartToken: null, orderToken: null });
    vi.mocked(shopFetch).mockRejectedValueOnce(new ApiError({ status: 404 }));
    await expect(loadOrder(ID)).rejects.toMatchObject({ location: '404' });
    vi.mocked(shopFetch).mockRejectedValueOnce(new ApiError({ status: 500 }));
    await expect(loadOrder(ID)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('pagar y cancelar', () => {
  beforeEach(() => {
    jar.values.set('sf_orders', JSON.stringify([{ orderId: ID, cartToken: 'guest-cart-token-0001' }]));
  });

  it('cobra con el token de Culqi y la clave de idempotencia', async () => {
    vi.mocked(shopCall).mockResolvedValue({
      ok: true,
      value: { status: 'paid', userMessage: null, payment: {}, order: order() },
    });
    expect(await payOrder(ID, { sourceId: 'tkn_test_abc123', deviceFingerprintId: 'dev' }, KEY)).toEqual({
      ok: true,
      data: { status: 'paid', userMessage: null },
    });
    expect(shopCall).toHaveBeenCalledWith(`/store/orders/${ID}/payments`, {
      method: 'POST',
      body: { sourceId: 'tkn_test_abc123', deviceFingerprintId: 'dev' },
      cartToken: 'guest-cart-token-0001',
      orderToken: null,
      idempotencyKey: KEY,
    });
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 422, code: 'payments.declined', detail: 'Fondos insuficientes' },
    });
    expect(await payOrder(ID, { sourceId: 'ype_123456' }, KEY)).toMatchObject({
      ok: false,
      message: 'Fondos insuficientes',
    });
  });

  it('rechaza tokens raros, claves inválidas y pedidos ajenos', async () => {
    expect(await payOrder(ID, { sourceId: '4111111111111111' }, KEY)).toMatchObject({ ok: false });
    expect(await payOrder(ID, { sourceId: 'tkn_test_abc123' }, 'x')).toMatchObject({ ok: false });
    expect(
      await payOrder('01a2c04f-160c-716b-a628-4404f824ed11', { sourceId: 'tkn_test_abc123' }, KEY),
    ).toMatchObject({ ok: false });
    expect(await cancelOrder('01a2c04f-160c-716b-a628-4404f824ed11')).toMatchObject({ ok: false });
    expect(shopCall).not.toHaveBeenCalled();
  });

  it('cancela con o sin motivo', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: order({ status: 'cancelled' }) });
    expect(await cancelOrder(ID, '  Me equivoqué ')).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(`/store/orders/${ID}/cancel`, {
      method: 'POST',
      body: { reason: 'Me equivoqué' },
      cartToken: 'guest-cart-token-0001',
      orderToken: null,
    });
    await cancelOrder(ID);
    expect(shopCall).toHaveBeenLastCalledWith(`/store/orders/${ID}/cancel`, {
      method: 'POST',
      body: {},
      cartToken: 'guest-cart-token-0001',
      orderToken: null,
    });
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 409, detail: 'Ya está pagado' } });
    expect(await cancelOrder(ID)).toMatchObject({ ok: false, message: 'Ya está pagado' });
  });
});

describe('configuración de pagos', () => {
  it('habilitado solo con llave pública', async () => {
    vi.mocked(publicGet).mockResolvedValueOnce({
      provider: 'culqi',
      enabled: true,
      publicKey: 'pk_test_1',
      currency: 'PEN',
    });
    expect(await paymentSetup()).toEqual({
      enabled: true,
      publicKey: 'pk_test_1',
      checkoutScript: 'https://js.culqi.com/checkout-js',
      threeDsScript: 'https://3ds.culqi.com',
    });
    vi.mocked(publicGet).mockResolvedValueOnce({
      provider: 'culqi',
      enabled: true,
      publicKey: null,
      currency: 'PEN',
    });
    expect((await paymentSetup()).enabled).toBe(false);
    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 503 }));
    expect(await paymentSetup()).toMatchObject({ enabled: false, publicKey: null });
    vi.mocked(publicGet).mockRejectedValueOnce(new TypeError('bug'));
    await expect(paymentSetup()).rejects.toBeInstanceOf(TypeError);
  });
});

describe('seguimiento del invitado', () => {
  it('con número y correo guarda el enlace firmado y lo usa', async () => {
    vi.mocked(shopCall).mockResolvedValueOnce({ ok: true, value: { orderId: ID, accessToken: LINK } });
    expect(await lookupOrder({ number: 'N.º 10002', email: ' Rosa@Cliente.PE ' })).toEqual({
      ok: true,
      data: { orderId: ID },
    });
    expect(shopCall).toHaveBeenCalledWith('/store/orders/lookup', {
      method: 'POST',
      auth: 'none',
      cartToken: null,
      body: { number: '10002', email: 'rosa@cliente.pe' },
    });
    expect(await orderAccess(ID)).toEqual({ cartToken: null, orderToken: LINK });
  });

  it('valida el formulario y explica por qué no lo encontró', async () => {
    expect(await lookupOrder({ number: 'abc', email: 'rosa@cliente.pe' })).toMatchObject({ ok: false });
    expect(await lookupOrder({ number: '10002', email: 'no' })).toMatchObject({ ok: false });
    expect(shopCall).not.toHaveBeenCalled();
    vi.mocked(shopCall).mockResolvedValueOnce({
      ok: false,
      problem: { status: 404, code: 'orders.lookup_not_found', detail: 'No encontramos un pedido' },
    });
    expect(await lookupOrder({ number: '10002', email: 'rosa@cliente.pe' })).toMatchObject({
      ok: false,
      message: 'No encontramos un pedido',
    });
    vi.mocked(shopCall).mockResolvedValueOnce({
      ok: false,
      problem: { status: 409, code: 'orders.lookup_account_order', detail: 'Inicia sesión' },
    });
    expect(await lookupOrder({ number: '10002', email: 'rosa@cliente.pe' })).toMatchObject({
      ok: false,
      loginRequired: true,
    });
    expect(jar.values.has('sf_orders')).toBe(false);
  });

  it('trae despachos y comprobantes solo de un pedido pagado y accesible', async () => {
    expect(await loadOrderTracking(order())).toEqual({ shipments: [], documents: [] });
    expect(await loadOrderTracking({ ...order(), status: 'confirmed' })).toEqual({
      shipments: [],
      documents: [],
    });
    jar.values.set('sf_orders', JSON.stringify([{ orderId: ID, accessToken: LINK }]));
    vi.mocked(shopFetch)
      .mockResolvedValueOnce([{ id: 's-1' }])
      .mockResolvedValueOnce([{ id: 'd-1' }]);
    expect(await loadOrderTracking({ ...order(), status: 'completed' })).toEqual({
      shipments: [{ id: 's-1' }],
      documents: [{ id: 'd-1' }],
    });
    expect(shopFetch).toHaveBeenCalledWith(`/store/orders/${ID}/shipments`, {
      cartToken: null,
      orderToken: LINK,
    });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cart, order } from '@/test/cart-fixtures';
import { cookieJar } from '@/test/next-mocks';
import { isValidDocument, isValidPhone, isValidRuc } from '@/lib/peru';
import { type CheckoutForm, checkoutRequest, checkoutSchema } from './schema';

const jar = cookieJar();
vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn() }));

const { shopCall } = await import('@/lib/server/shop');
const { placeOrder } = await import('./actions');

const KEY = '01a2c04f-160c-716b-a628-4404f824ed00';

function form(overrides: Partial<CheckoutForm> = {}): CheckoutForm {
  return {
    guest: true,
    contact: { email: 'ana@example.com', name: 'Ana Prueba', phone: '' },
    addressMode: 'new',
    addressId: '',
    address: {
      recipientName: 'Ana Prueba',
      phone: '987654321',
      addressLine1: 'Av. Larco 123',
      addressLine2: '',
      reference: 'Frente al parque',
    },
    invoice: {
      kind: 'boleta',
      documentType: 'dni',
      documentNumber: '12345678',
      name: 'Ana Prueba',
      fiscalAddress: '',
    },
    customerNote: '',
    acceptTerms: true,
    ...overrides,
  };
}

function errors(value: CheckoutForm): string[] {
  const result = checkoutSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

describe('documentos y teléfonos de Perú', () => {
  it('RUC con dígito verificador, DNI, CE, pasaporte y celular', () => {
    expect(isValidRuc('20100070970')).toBe(true);
    expect(isValidRuc('20100070971')).toBe(false);
    expect(isValidRuc('30100070970')).toBe(false);
    expect(isValidRuc('10000000022')).toBe(true);
    expect(isValidRuc('20000000010')).toBe(true);
    expect(isValidDocument('dni', '1234567')).toBe(false);
    expect(isValidDocument('ce', 'ABC123456')).toBe(true);
    expect(isValidDocument('passport', 'X1')).toBe(false);
    expect(isValidDocument('ruc', '20100070970')).toBe(true);
    expect(isValidPhone('987 654 321')).toBe(true);
    expect(isValidPhone('+51 987654321')).toBe(true);
    expect(isValidPhone('+34612345678')).toBe(true);
    expect(isValidPhone('12345')).toBe(false);
  });
});

describe('formulario del checkout', () => {
  it('acepta un invitado con boleta y arma el pedido', () => {
    const values = checkoutSchema.parse(
      form({ contact: { email: 'ana@example.com', name: 'Ana', phone: '987654321' } }),
    );
    expect(checkoutRequest(values, '150122', 5990)).toEqual({
      contact: { email: 'ana@example.com', name: 'Ana', phone: '987654321' },
      shippingAddress: {
        recipientName: 'Ana Prueba',
        phone: '987654321',
        ubigeoCode: '150122',
        addressLine1: 'Av. Larco 123',
        reference: 'Frente al parque',
      },
      invoice: { kind: 'boleta', documentType: 'dni', documentNumber: '12345678', name: 'Ana Prueba' },
      acceptTerms: true,
      expectedTotalCents: 5990,
    });
  });

  it('cliente con dirección guardada y factura', () => {
    const values = checkoutSchema.parse(
      form({
        guest: false,
        contact: { email: '', name: '', phone: '' },
        addressMode: 'saved',
        addressId: 'a1',
        invoice: {
          kind: 'factura',
          documentType: 'ruc',
          documentNumber: '20100070970',
          name: 'Empresa SAC',
          fiscalAddress: 'Av. Arequipa 100, Lima',
        },
        customerNote: 'Tocar el timbre',
        address: { recipientName: '', phone: '', addressLine1: '' },
      }),
    );
    expect(checkoutRequest(values, '150122', 100)).toEqual({
      contact: {},
      shippingAddressId: 'a1',
      invoice: {
        kind: 'factura',
        documentType: 'ruc',
        documentNumber: '20100070970',
        name: 'Empresa SAC',
        fiscalAddress: 'Av. Arequipa 100, Lima',
      },
      acceptTerms: true,
      expectedTotalCents: 100,
      customerNote: 'Tocar el timbre',
    });
  });

  it('marca cada campo con error', () => {
    expect(
      errors(
        form({
          contact: { email: 'no', name: 'A', phone: '12' },
          address: { recipientName: '', phone: '1', addressLine1: 'x' },
          invoice: { kind: 'factura', documentType: 'dni', documentNumber: '1', name: '', fiscalAddress: '' },
          acceptTerms: false,
        }),
      ),
    ).toEqual([
      'acceptTerms',
      'contact.email',
      'contact.name',
      'contact.phone',
      'address.recipientName',
      'address.phone',
      'address.addressLine1',
      'invoice.documentType',
      'invoice.documentNumber',
      'invoice.name',
      'invoice.fiscalAddress',
    ]);
    expect(errors(form({ addressMode: 'saved', addressId: '' }))).toEqual(['addressId']);
    expect(
      errors(
        form({
          invoice: { kind: 'boleta', documentType: 'ruc', documentNumber: '20100070970', name: 'Ana' },
        }),
      ),
    ).toEqual(['invoice.documentType']);
  });
});

describe('crear el pedido', () => {
  beforeEach(() => {
    vi.mocked(shopCall).mockReset();
    jar.values.clear();
    jar.values.set('sf_cart', 'guest-cart-token-0001');
  });

  it('invitado: guarda el acceso al pedido y olvida el carrito', async () => {
    vi.mocked(shopCall)
      .mockResolvedValueOnce({ ok: true, value: cart() })
      .mockResolvedValueOnce({ ok: true, value: order() });
    expect(await placeOrder(form(), 5990, KEY)).toEqual({ ok: true, data: { orderId: order().id } });
    expect(shopCall).toHaveBeenLastCalledWith(
      '/store/checkout',
      expect.objectContaining({ method: 'POST', idempotencyKey: KEY }),
    );
    expect(JSON.parse(jar.values.get('sf_orders') ?? '[]')).toEqual([
      { orderId: order().id, cartToken: 'guest-cart-token-0001' },
    ]);
    expect(jar.values.has('sf_cart')).toBe(false);
  });

  it('con sesión no toca las cookies del carrito', async () => {
    jar.values.set('sf_access', 'jwt');
    vi.mocked(shopCall)
      .mockResolvedValueOnce({ ok: true, value: cart() })
      .mockResolvedValueOnce({ ok: true, value: order() });
    const result = await placeOrder(form({ contact: { email: '', name: '', phone: '' } }), 5990, KEY);
    expect(result.ok).toBe(true);
    expect(jar.values.has('sf_orders')).toBe(false);
  });

  it('rechaza datos inválidos, carrito sin destino y errores del backend', async () => {
    expect(await placeOrder(form(), 5990, 'x')).toMatchObject({ ok: false });
    expect(await placeOrder(form(), -1, KEY)).toMatchObject({ ok: false });
    expect(await placeOrder(form({ acceptTerms: false }), 5990, KEY)).toMatchObject({
      ok: false,
      message: expect.stringContaining('aceptar'),
    });
    expect(shopCall).not.toHaveBeenCalled();
    vi.mocked(shopCall).mockResolvedValueOnce({ ok: false, problem: { status: 502 } });
    expect(await placeOrder(form(), 5990, KEY)).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValueOnce({ ok: true, value: cart({ shipping: null }) });
    expect(await placeOrder(form(), 5990, KEY)).toMatchObject({
      ok: false,
      message: expect.stringContaining('distrito'),
    });
    vi.mocked(shopCall)
      .mockResolvedValueOnce({ ok: true, value: cart() })
      .mockResolvedValueOnce({
        ok: false,
        problem: {
          status: 409,
          code: 'checkout.total_changed',
          detail: 'Cambió',
          details: { totalCents: 6990 },
        },
      });
    expect(await placeOrder(form(), 5990, KEY)).toMatchObject({
      ok: false,
      code: 'checkout.total_changed',
      details: { totalCents: 6990 },
    });
  });
});

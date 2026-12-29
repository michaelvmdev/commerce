import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cart, cartLine } from '@/test/cart-fixtures';

vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn(), shopFetch: vi.fn() }));
vi.mock('@/lib/server/cart-cookie', () => ({ keepCartToken: vi.fn() }));

const { shopCall, shopFetch } = await import('@/lib/server/shop');
const { keepCartToken } = await import('@/lib/server/cart-cookie');
const actions = await import('./actions');
const { loadCart } = await import('./cart');
const { checkoutBlocker, deliveryLabel, isBlocking, issueMessage, selectedShipping } =
  await import('./presentation');

const LINE = '01a2b5ae-5c61-76af-bcb7-fadb0a8e7001';

beforeEach(() => {
  vi.mocked(shopCall).mockReset();
  vi.mocked(keepCartToken).mockReset();
});

describe('avisos y estado del carrito', () => {
  it('explica cada aviso de línea', () => {
    expect(issueMessage({ code: 'unavailable' })).toMatch(/ya no está a la venta/);
    expect(issueMessage({ code: 'price_changed', previousCents: 4990, currentCents: 3990 })).toMatch(
      /de S\/\s?49\.90 a S\/\s?39\.90/,
    );
    expect(issueMessage({ code: 'price_changed' })).toBe('El precio cambió desde que lo agregaste.');
    expect(issueMessage({ code: 'quantity_below_min', min: 3 })).toBe('La compra mínima es de 3 unidades.');
    expect(issueMessage({ code: 'quantity_below_min' })).toBe('La compra mínima es de 1 unidades.');
    expect(issueMessage({ code: 'quantity_above_max', max: 5 })).toBe('Puedes llevar hasta 5 unidades.');
    expect(issueMessage({ code: 'quantity_above_max' })).toBe('Puedes llevar hasta 1 unidades.');
    expect(issueMessage({ code: 'quantity_step', step: 2 })).toBe('Se vende en múltiplos de 2.');
    expect(issueMessage({ code: 'quantity_step' })).toBe('Se vende en múltiplos de 1.');
    expect(issueMessage({ code: 'insufficient_stock', available: 2 })).toBe('Solo quedan 2 unidades.');
    expect(issueMessage({ code: 'insufficient_stock', available: 0 })).toBe(
      'No queda stock de este producto.',
    );
    expect(issueMessage({ code: 'insufficient_stock' })).toBe('No queda stock de este producto.');
    expect(isBlocking({ code: 'price_changed' })).toBe(false);
    expect(isBlocking({ code: 'unavailable' })).toBe(true);
  });

  it('fecha estimada y qué falta para pagar', () => {
    expect(deliveryLabel({ from: '2026-12-31', to: '2027-01-05' })).toBe(
      'Llega entre el 31/12/2026 y el 05/01/2027',
    );
    expect(deliveryLabel({ from: '2026-12-31', to: '2026-12-31' })).toBe('Llega el 31/12/2026');
    expect(checkoutBlocker(cart())).toBeNull();
    expect(selectedShipping(cart())?.methodCode).toBe('standard');
    expect(selectedShipping(cart({ shipping: null }))).toBeNull();
    expect(checkoutBlocker(cart({ lines: [] }))).toBe('Tu carrito está vacío.');
    expect(checkoutBlocker(cart({ checkoutReady: false }))).toMatch(/avisos/);
    expect(checkoutBlocker(cart({ shipping: null }))).toMatch(/distrito/);
    const base = cart().shipping;
    if (base === null) throw new Error('fixture');
    expect(checkoutBlocker(cart({ shipping: { ...base, covered: false } }))).toMatch(/no hacemos envíos/);
    expect(checkoutBlocker(cart({ shipping: { ...base, selectedMethodId: null } }))).toBe(
      'Elige un método de envío.',
    );
  });
});

describe('acciones del carrito', () => {
  it('cada cambio devuelve el carrito y guarda el token del invitado', async () => {
    const updated = cart({ lines: [cartLine({ quantity: 2 })] });
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { cartToken: 'tok', cart: updated } });
    expect(await actions.updateLineQuantity(LINE, 2)).toEqual({ ok: true, data: updated });
    expect(shopCall).toHaveBeenLastCalledWith(`/store/cart/lines/${LINE}`, {
      method: 'PATCH',
      body: { quantity: 2 },
    });
    expect(keepCartToken).toHaveBeenCalledWith('tok');
    await actions.removeLine(LINE);
    expect(shopCall).toHaveBeenLastCalledWith(`/store/cart/lines/${LINE}`, { method: 'DELETE' });
    await actions.saveForLater(LINE);
    expect(shopCall).toHaveBeenLastCalledWith(`/store/cart/lines/${LINE}/save-for-later`, { method: 'POST' });
    await actions.moveToCart(LINE);
    expect(shopCall).toHaveBeenLastCalledWith(`/store/cart/lines/${LINE}/move-to-cart`, { method: 'POST' });
    await actions.applyCoupon('  BIENVENIDA ');
    expect(shopCall).toHaveBeenLastCalledWith('/store/cart/coupons', {
      method: 'POST',
      body: { code: 'BIENVENIDA' },
    });
    await actions.removeCoupon('A B');
    expect(shopCall).toHaveBeenLastCalledWith('/store/cart/coupons/A%20B', { method: 'DELETE' });
    await actions.chooseShipping('150122');
    expect(shopCall).toHaveBeenLastCalledWith('/store/cart/shipping', {
      method: 'PUT',
      body: { ubigeoCode: '150122' },
    });
    await actions.chooseShipping('150122', 'express');
    expect(shopCall).toHaveBeenLastCalledWith('/store/cart/shipping', {
      method: 'PUT',
      body: { ubigeoCode: '150122', methodCode: 'express' },
    });
    await actions.clearShipping();
    expect(shopCall).toHaveBeenLastCalledWith('/store/cart/shipping', { method: 'DELETE' });
  });

  it('valida antes de llamar y traduce los errores', async () => {
    for (const result of [
      await actions.updateLineQuantity('x', 1),
      await actions.updateLineQuantity(LINE, -1),
      await actions.removeLine('x'),
      await actions.saveForLater('x'),
      await actions.moveToCart('x'),
      await actions.applyCoupon(' a '),
      await actions.removeCoupon(''),
      await actions.chooseShipping('15'),
      await actions.chooseShipping('150122', 'no válido'),
    ]) {
      expect(result.ok).toBe(false);
    }
    expect(shopCall).not.toHaveBeenCalled();
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 422, code: 'promotions.coupon_invalid', detail: 'Cupón vencido' },
    });
    expect(await actions.applyCoupon('VIEJO')).toEqual({
      ok: false,
      message: 'Cupón vencido',
      code: 'promotions.coupon_invalid',
    });
    expect(keepCartToken).not.toHaveBeenCalled();
  });

  it('lee el carrito sin caché', async () => {
    vi.mocked(shopFetch).mockResolvedValue(cart());
    expect(await loadCart()).toEqual(cart());
    expect(shopFetch).toHaveBeenCalledWith('/store/cart');
  });
});

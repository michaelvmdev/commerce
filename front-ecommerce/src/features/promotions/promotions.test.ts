import { describe, expect, it, vi } from 'vitest';
import { type StorePromotionDto } from '@/generated/store/model';

vi.mock('@/lib/server/shop', () => ({ publicGet: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
const { publicGet } = await import('@/lib/server/shop');
const { ApiError } = await import('@/lib/api/problem');
const {
  durationText,
  promotionConditions,
  promotionHref,
  stockText,
  storePromotion,
  storePromotions,
  termsHref,
} = await import('./promotions');

const ID = '0193a1b2-c3d4-7e5f-8a6b-000000000001';
/** `Intl` separa «S/» del monto con un espacio duro. */
const conditions = (p: StorePromotionDto) =>
  promotionConditions(p).map((line) => line.replace(/\u00a0/g, ' '));

function promotion(overrides: Partial<StorePromotionDto> = {}): StorePromotionDto {
  return {
    id: ID,
    name: '3x2 en polos',
    description: null,
    promotionClass: 'product',
    trigger: 'automatic',
    benefit: '3x2',
    status: 'active',
    startsAt: '2026-12-01T05:00:00.000Z',
    endsAt: '2026-12-31T05:00:00.000Z',
    minimumUnitsAvailable: null,
    conditionLogic: 'all',
    minimumSubtotalCents: null,
    minimumQuantity: null,
    tiers: [],
    requiresAccount: false,
    firstOrderOnly: false,
    restrictedAudience: false,
    restrictedDestinations: false,
    shippingMethodCodes: [],
    usageLimitPerCustomer: null,
    maxApplicationsPerOrder: null,
    maxDiscountCents: null,
    excludeDiscountedItems: false,
    appliesToSelectedProducts: false,
    exclusive: false,
    combinesWithProduct: false,
    combinesWithOrder: true,
    terms: null,
    ...overrides,
  };
}

describe('lecturas', () => {
  it('pide el listado con la etiqueta de caché y lo deja vacío si el backend falla', async () => {
    vi.mocked(publicGet).mockResolvedValueOnce([promotion()]);
    expect(await storePromotions()).toHaveLength(1);
    expect(publicGet).toHaveBeenLastCalledWith('/store/promotions', { tags: ['promotions'] });

    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 502 }));
    expect(await storePromotions()).toEqual([]);
    vi.mocked(publicGet).mockRejectedValueOnce(new TypeError('bug'));
    await expect(storePromotions()).rejects.toBeInstanceOf(TypeError);
  });

  it('la ficha valida el id y responde 404 si el backend no la tiene', async () => {
    await expect(storePromotion('no-es-uuid')).rejects.toThrow('NEXT_NOT_FOUND');
    vi.mocked(publicGet).mockResolvedValueOnce(promotion());
    expect((await storePromotion(ID)).name).toBe('3x2 en polos');
    expect(publicGet).toHaveBeenLastCalledWith(`/store/promotions/${ID}`, {
      tags: ['promotions', `promotion:${ID}`],
    });
    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 404 }));
    await expect(storePromotion(ID)).rejects.toThrow('NEXT_NOT_FOUND');
    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 503 }));
    await expect(storePromotion(ID)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('presentación (DL 1044)', () => {
  it('enlaza la ficha y la versión de los T&C', () => {
    expect(promotionHref(ID)).toBe(`/promociones/${ID}`);
    expect(termsHref(promotion())).toBeNull();
    expect(
      termsHref(promotion({ terms: { documentCode: 'promo_polos', title: 'T&C', versionNumber: 2 } })),
    ).toBe('/legal/promo_polos/version/2');
  });

  it('muestra la duración en hora de Lima y el stock mínimo', () => {
    expect(durationText(promotion())).toBe('Del 01/12/2026, 00:00 al 31/12/2026, 00:00 (hora de Lima)');
    expect(durationText(promotion({ endsAt: null }))).toBe('Desde el 01/12/2026, 00:00 (hora de Lima)');
    expect(stockText(promotion())).toBeNull();
    expect(stockText(promotion({ minimumUnitsAvailable: 1 }))).toBe('Stock mínimo disponible: 1 unidad');
    expect(stockText(promotion({ minimumUnitsAvailable: 120 }))).toBe(
      'Stock mínimo disponible: 120 unidades',
    );
  });

  it('arma las condiciones de una de producto', () => {
    expect(
      conditions(
        promotion({
          minimumSubtotalCents: 10_000,
          minimumQuantity: 3,
          appliesToSelectedProducts: true,
          excludeDiscountedItems: true,
          requiresAccount: true,
          usageLimitPerCustomer: 1,
          maxApplicationsPerOrder: 2,
          maxDiscountCents: 5_000,
        }),
      ),
    ).toEqual([
      'Se aplica sola en el carrito cuando se cumplen las condiciones.',
      'Requiere una compra mínima de S/ 100.00 y al menos 3 unidades.',
      'Solo para los productos indicados en los términos y condiciones.',
      'No aplica a productos que ya tienen precio rebajado.',
      'Necesitas iniciar sesión con tu cuenta.',
      'Un uso por cliente.',
      'Se aplica hasta 2 veces por pedido.',
      'Descuento máximo por pedido: S/ 50.00.',
      'Se acumula con descuentos sobre el pedido.',
    ]);
  });

  it('arma las condiciones de una de pedido escalonada por cupón', () => {
    expect(
      conditions(
        promotion({
          promotionClass: 'order',
          trigger: 'coupon',
          conditionLogic: 'any',
          minimumSubtotalCents: 20_000,
          minimumQuantity: 1,
          tiers: [
            { minSubtotalCents: 20_000, amountCents: null, percent: 5 },
            { minSubtotalCents: 50_000, amountCents: 5_000, percent: null },
          ],
          firstOrderOnly: true,
          requiresAccount: true,
          usageLimitPerCustomer: 3,
          combinesWithProduct: false,
        }),
      ),
    ).toEqual([
      'Se aplica con un código de cupón.',
      'Requiere una compra mínima de S/ 200.00 o al menos 1 unidad.',
      'Desde S/ 200.00: 5 % de descuento.',
      'Desde S/ 500.00: S/ 50.00 de descuento.',
      'Solo en tu primera compra con cuenta.',
      'Hasta 3 usos por cliente.',
      'No se acumula con descuentos por producto.',
    ]);
  });

  it('arma las condiciones de envío y de las exclusivas o dirigidas', () => {
    expect(
      conditions(
        promotion({
          promotionClass: 'shipping',
          excludeDiscountedItems: true,
          restrictedDestinations: true,
          shippingMethodCodes: ['standard'],
        }),
      ),
    ).toEqual([
      'Se aplica sola en el carrito cuando se cumplen las condiciones.',
      'Solo para envíos a ciertas zonas del país.',
      'Solo con ciertos métodos de envío.',
    ]);
    expect(conditions(promotion({ exclusive: true, restrictedAudience: true }))).toEqual([
      'Se aplica sola en el carrito cuando se cumplen las condiciones.',
      'Solo para clientes seleccionados.',
      'No se acumula con otras promociones.',
    ]);
    expect(conditions(promotion({ combinesWithOrder: false })).at(-1)).toBe(
      'No se acumula con descuentos sobre el pedido.',
    );
  });
});

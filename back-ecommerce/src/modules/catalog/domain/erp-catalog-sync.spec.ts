import {
  disambiguatedSlug,
  type ErpProductSnapshot,
  type ErpVariantSnapshot,
  isNewerPrice,
  planProductSync,
  slugify,
} from './erp-catalog-sync';

const variant = (overrides: Partial<ErpVariantSnapshot> = {}): ErpVariantSnapshot => ({
  variantId: '0193a1b2-c3d4-7e5f-8a6b-0000000000b1',
  sku: 'POLO-M-ROJO',
  name: 'Polo - M / Rojo',
  optionValues: { Talla: 'M', Color: 'Rojo' },
  isSellable: true,
  weightGrams: 200,
  status: 'active',
  ...overrides,
});

const snapshot = (overrides: Partial<ErpProductSnapshot> = {}): ErpProductSnapshot => ({
  productId: '0193a1b2-c3d4-7e5f-8a6b-0000000000a1',
  name: 'Polo',
  kind: 'variant',
  status: 'active',
  version: 0,
  variants: [variant(), variant({ variantId: 'v2', optionValues: { Talla: 'L', Color: 'Rojo' } })],
  ...overrides,
});

describe('planProductSync', () => {
  it('crea la ficha en borrador con las opciones en orden de aparición', () => {
    expect(planProductSync(null, snapshot())).toEqual({
      kind: 'create',
      publicationStatus: 'draft',
      isSellable: true,
      optionNames: ['Talla', 'Color'],
    });
  });

  it('descarta versiones atrasadas o repetidas', () => {
    const current = { sourceVersion: 3, publicationStatus: 'published' as const };
    expect(planProductSync(current, snapshot({ version: 3 }))).toEqual({ kind: 'stale' });
    expect(planProductSync(current, snapshot({ version: 2 }))).toEqual({ kind: 'stale' });
    expect(planProductSync(current, snapshot({ version: 4 }))).toMatchObject({
      kind: 'update',
      publicationStatus: 'published',
    });
  });

  it('oculta lo publicado cuando el ERP archiva; no toca borradores ni fichas ocultas', () => {
    const archived = snapshot({ version: 5, status: 'archived' });
    expect(planProductSync({ sourceVersion: 1, publicationStatus: 'published' }, archived)).toMatchObject({
      publicationStatus: 'hidden',
      isSellable: false,
    });
    expect(planProductSync({ sourceVersion: 1, publicationStatus: 'draft' }, archived)).toMatchObject({
      publicationStatus: 'draft',
    });
  });

  it('es vendible solo si el producto y alguna variante están activos y vendibles', () => {
    const sellable = (overrides: Partial<ErpProductSnapshot>) =>
      (planProductSync(null, snapshot(overrides)) as { isSellable: boolean }).isSellable;
    expect(sellable({ status: 'inactive' })).toBe(false);
    expect(sellable({ variants: [variant({ isSellable: false }), variant({ status: 'inactive' })] })).toBe(
      false,
    );
    expect(sellable({ variants: [variant({ isSellable: false }), variant({ variantId: 'v3' })] })).toBe(true);
    expect(planProductSync(null, snapshot({ variants: [variant({ optionValues: {} })] }))).toMatchObject({
      optionNames: [],
    });
  });
});

describe('isNewerPrice', () => {
  it('aplica si no hay precio previo o la versión es mayor', () => {
    expect(isNewerPrice(null, 0)).toBe(true);
    expect(isNewerPrice(2, 3)).toBe(true);
    expect(isNewerPrice(3, 3)).toBe(false);
    expect(isNewerPrice(3, 1)).toBe(false);
  });
});

describe('slugify / disambiguatedSlug', () => {
  it('genera slugs legibles en minúsculas, sin tildes ni símbolos', () => {
    expect(slugify('Polo Niño – Algodón 100%')).toBe('polo-nino-algodon-100');
    expect(slugify('  ¡Oferta!  Café   Orgánico  ')).toBe('oferta-cafe-organico');
    expect(slugify('***')).toBe('producto');
    expect(slugify(`${'a'.repeat(199)} b`)).toBe('a'.repeat(199));
  });

  it('desambigua con un sufijo estable del id sin pasar de 200 caracteres', () => {
    expect(disambiguatedSlug('polo', '0193a1b2-c3d4-7e5f-8a6b-0000000000a1')).toBe('polo-000000a1');
    expect(disambiguatedSlug('a'.repeat(200), '0193a1b2-c3d4-7e5f-8a6b-0000000000a1')).toHaveLength(200);
  });
});

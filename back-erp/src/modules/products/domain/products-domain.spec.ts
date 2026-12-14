import { unwrap } from '@commerce/kernel';
import { newBrand, newCategory } from './catalog-references';
import { Barcode, Sku } from './identifiers';
import { Product, ProductChanged, ProductCreated, type NewVariantInput } from './product';
import {
  COMPARE_AT_LOOKBACK_DAYS,
  VariantPrice,
  VariantPriceChanged,
  type VariantPriceProps,
} from './variant-price';

const NOW = new Date('2026-12-13T15:00:00.000Z');
const LATER = new Date('2026-12-14T15:00:00.000Z');
const DAY_MS = 86_400_000;

function variant(id: string, sku: string, optionValues: Record<string, string> = {}): NewVariantInput {
  return { id, sku, optionValues };
}

function simpleProduct(): Product {
  return unwrap(
    Product.create({
      id: 'p-1',
      name: '  Taza   de cerámica ',
      kind: 'simple',
      variants: [variant('v-1', 'taza-001')],
      now: NOW,
    }),
  );
}

function polo(): Product {
  return unwrap(
    Product.create({
      id: 'p-2',
      name: 'Polo básico',
      kind: 'variant',
      description: 'Algodón pima',
      categoryId: 'c-1',
      brandId: 'b-1',
      variants: [
        variant('v-1', 'POLO-ROJ-S', { Color: 'Rojo', Talla: 'S' }),
        variant('v-2', 'POLO-ROJ-M', { Color: 'Rojo', Talla: 'M' }),
      ],
      now: NOW,
    }),
  );
}

/** Simula guardar y volver a leer (el agregado deja de ser nuevo). */
function reload(product: Product): Product {
  product.pullDomainEvents();
  return Product.restore(product.id, { ...product.snapshot() });
}

describe('Sku y Barcode', () => {
  it('normaliza el SKU a mayúsculas y rechaza caracteres inválidos', () => {
    expect(unwrap(Sku.of(' polo-roj.s_1 ')).value).toBe('POLO-ROJ.S_1');
    for (const raw of ['', '-ABC', 'CON ESPACIO', 'Ñ1', 'X'.repeat(61)]) {
      expect(Sku.of(raw)).toMatchObject({ ok: false, error: { code: 'products.invalid_sku' } });
    }
  });

  it('valida el dígito verificador GTIN', () => {
    expect(unwrap(Barcode.of('7751271002141')).value).toBe('7751271002141'); // EAN-13
    expect(unwrap(Barcode.of('96385074')).value).toBe('96385074'); // EAN-8
    expect(unwrap(Barcode.of('036000291452')).value).toBe('036000291452'); // UPC-A
    for (const raw of ['7751271002142', '123', 'ABCDEFGHIJKLM']) {
      expect(Barcode.of(raw)).toMatchObject({ ok: false, error: { code: 'products.invalid_barcode' } });
    }
  });
});

describe('Product', () => {
  describe('alta', () => {
    it('crea un producto simple con una variante activa y valores por defecto', () => {
      const product = simpleProduct();
      expect(product.isNew).toBe(true);
      expect(product.nextVersion).toBe(0);
      expect(product.name).toBe('Taza de cerámica');
      expect(product.kind).toBe('simple');
      expect(product.status).toBe('active');
      expect(product.optionNames).toEqual([]);
      expect(product.variants).toEqual([
        {
          id: 'v-1',
          sku: 'TAZA-001',
          name: 'Taza de cerámica',
          optionValues: {},
          barcode: null,
          baseUomCode: 'NIU',
          taxCategory: 'gravado',
          isSellable: true,
          weightGrams: null,
          status: 'active',
        },
      ]);
      expect(product.pullDomainEvents()).toEqual([new ProductCreated('p-1', NOW)]);
    });

    it('nombra las variantes con sus opciones y expone los ejes', () => {
      const product = polo();
      expect(product.optionNames).toEqual(['Color', 'Talla']);
      expect(product.variants.map((v) => v.name)).toEqual([
        'Polo básico - Rojo / S',
        'Polo básico - Rojo / M',
      ]);
      expect(product.snapshot()).toMatchObject({
        description: 'Algodón pima',
        categoryId: 'c-1',
        brandId: 'b-1',
      });
    });

    it.each([
      ['tipo no soportado', { kind: 'bundle' }, 'products.unsupported_kind'],
      ['nombre vacío', { name: '   ' }, 'products.invalid_name'],
      ['sin variantes', { variants: [] }, 'products.no_variants'],
      [
        'simple con dos variantes',
        { variants: [variant('a', 'A'), variant('b', 'B')] },
        'products.simple_single_variant',
      ],
      [
        'simple con opciones',
        { variants: [variant('a', 'A', { Color: 'Rojo' })] },
        'products.simple_without_options',
      ],
      ['SKU inválido', { variants: [variant('a', 'mal sku')] }, 'products.invalid_sku'],
      [
        'código de barras inválido',
        { variants: [{ id: 'a', sku: 'A', barcode: '123' }] },
        'products.invalid_barcode',
      ],
      ['peso no entero', { variants: [{ id: 'a', sku: 'A', weightGrams: 1.5 }] }, 'products.invalid_weight'],
    ])('rechaza %s', (_label, overrides, code) => {
      const result = Product.create({
        id: 'p',
        name: 'Algo',
        kind: 'simple',
        variants: [variant('v', 'SKU-1')],
        now: NOW,
        ...overrides,
      });
      expect(result).toMatchObject({ ok: false, error: { code } });
    });

    it.each([
      [
        'SKU repetido',
        [variant('a', 'X', { Color: 'Rojo' }), variant('b', 'x', { Color: 'Azul' })],
        'products.duplicate_sku',
      ],
      [
        'combinación repetida',
        [variant('a', 'A', { Color: 'Rojo' }), variant('b', 'B', { color: 'rojo' })],
        'products.duplicate_combination',
      ],
      [
        'opciones distintas',
        [variant('a', 'A', { Color: 'Rojo' }), variant('b', 'B', { Talla: 'M' })],
        'products.option_mismatch',
      ],
      ['sin opciones', [variant('a', 'A')], 'products.invalid_options'],
      [
        'más de 3 opciones',
        [variant('a', 'A', { a: '1', b: '2', c: '3', d: '4' })],
        'products.invalid_options',
      ],
      ['valor vacío', [variant('a', 'A', { Color: ' ' })], 'products.invalid_options'],
      ['opción repetida', [variant('a', 'A', { Color: 'Rojo', color: 'Azul' })], 'products.invalid_options'],
      [
        'valor no textual',
        [variant('a', 'A', { Talla: 42 as unknown as string })],
        'products.invalid_options',
      ],
    ])('con variantes rechaza %s', (_label, variants, code) => {
      expect(Product.create({ id: 'p', name: 'Polo', kind: 'variant', variants, now: NOW })).toMatchObject({
        ok: false,
        error: { code },
      });
    });

    it('limita la cantidad de variantes', () => {
      const variants = Array.from({ length: 101 }, (_, i) => variant(`v${i}`, `SKU-${i}`, { Talla: `${i}` }));
      expect(Product.create({ id: 'p', name: 'Polo', kind: 'variant', variants, now: NOW })).toMatchObject({
        ok: false,
        error: { code: 'products.too_many_variants' },
      });
    });
  });

  describe('cambios', () => {
    it('actualiza los datos y registra un solo ProductChanged por operación', () => {
      const product = reload(polo());
      expect(product.isNew).toBe(false);
      expect(product.nextVersion).toBe(1);
      unwrap(
        product.updateDetails(
          { name: 'Polo pima', description: '  ', categoryId: null, brandId: 'b-2' },
          LATER,
        ),
      );
      unwrap(product.updateVariant('v-1', { isSellable: false }, LATER));
      expect(product.snapshot()).toMatchObject({
        name: 'Polo pima',
        description: null,
        categoryId: null,
        brandId: 'b-2',
        updatedAt: LATER,
      });
      expect(product.pullDomainEvents()).toEqual([new ProductChanged('p-2', LATER)]);
    });

    it('no registra cambios si los valores son iguales', () => {
      const product = reload(polo());
      unwrap(product.updateDetails({ name: 'Polo básico', categoryId: 'c-1' }, LATER));
      unwrap(product.updateDetails({}, LATER));
      unwrap(product.updateVariant('v-1', { name: 'Polo básico - Rojo / S', isSellable: true }, LATER));
      expect(product.pullDomainEvents()).toEqual([]);
      expect(product.snapshot().updatedAt).toEqual(NOW);
    });

    it('valida los datos editados', () => {
      const product = reload(polo());
      expect(product.updateDetails({ name: '' }, LATER)).toMatchObject({
        error: { code: 'products.invalid_name' },
      });
      expect(product.updateVariant('v-1', { name: '' }, LATER)).toMatchObject({
        error: { code: 'products.invalid_name' },
      });
      expect(product.updateVariant('v-1', { barcode: '1' }, LATER)).toMatchObject({
        error: { code: 'products.invalid_barcode' },
      });
      expect(product.updateVariant('v-1', { weightGrams: 0 }, LATER)).toMatchObject({
        error: { code: 'products.invalid_weight' },
      });
      expect(product.updateVariant('nope', {}, LATER)).toMatchObject({
        error: { code: 'products.variant_not_found' },
      });
    });

    it('edita la variante sin cambiar su SKU', () => {
      const product = reload(polo());
      unwrap(
        product.updateVariant(
          'v-2',
          { name: 'Polo rojo M', barcode: '7751271002141', taxCategory: 'exonerado', weightGrams: 180 },
          LATER,
        ),
      );
      expect(product.findVariant('v-2')).toMatchObject({
        sku: 'POLO-ROJ-M',
        name: 'Polo rojo M',
        barcode: '7751271002141',
        taxCategory: 'exonerado',
        weightGrams: 180,
      });
      unwrap(product.updateVariant('v-2', { barcode: null, weightGrams: null }, LATER));
      expect(product.findVariant('v-2')).toMatchObject({ barcode: null, weightGrams: null });
    });

    it('agrega variantes respetando las opciones existentes', () => {
      const product = reload(polo());
      const added = unwrap(
        product.addVariant(variant('v-3', 'POLO-AZU-M', { color: 'Azul', talla: 'M' }), LATER),
      );
      expect(added.optionValues).toEqual({ Color: 'Azul', Talla: 'M' });
      expect(product.pullDomainEvents()).toEqual([new ProductChanged('p-2', LATER)]);
      expect(
        product.addVariant(variant('v-4', 'POLO-AZU-M2', { Color: 'Azul', Talla: 'M' }), LATER),
      ).toMatchObject({
        error: { code: 'products.duplicate_combination' },
      });
    });

    it('un producto simple no admite más variantes', () => {
      const product = reload(simpleProduct());
      expect(product.addVariant(variant('v-2', 'TAZA-002'), LATER)).toMatchObject({
        error: { code: 'products.simple_single_variant' },
      });
    });
  });

  describe('estados', () => {
    it('inactiva y reactiva el producto', () => {
      const product = reload(polo());
      unwrap(product.changeStatus('inactive', LATER));
      unwrap(product.changeStatus('inactive', LATER));
      expect(product.status).toBe('inactive');
      unwrap(product.changeStatus('active', LATER));
      expect(product.status).toBe('active');
    });

    it('archivar es final y archiva todas las variantes', () => {
      const product = reload(polo());
      unwrap(product.changeStatus('archived', LATER));
      expect(product.variants.every((v) => v.status === 'archived')).toBe(true);
      for (const attempt of [
        product.changeStatus('active', LATER),
        product.updateDetails({ name: 'Otro' }, LATER),
        product.addVariant(variant('v-9', 'X9', { Color: 'Verde', Talla: 'L' }), LATER),
        product.updateVariant('v-1', { isSellable: false }, LATER),
        product.changeVariantStatus('v-1', 'active', LATER),
      ]) {
        expect(attempt).toMatchObject({ ok: false, error: { code: 'products.archived' } });
      }
    });

    it('archiva una variante pero nunca la última', () => {
      const product = reload(polo());
      unwrap(product.changeVariantStatus('v-1', 'inactive', LATER));
      unwrap(product.changeVariantStatus('v-1', 'inactive', LATER));
      unwrap(product.changeVariantStatus('v-1', 'archived', LATER));
      expect(product.changeVariantStatus('v-1', 'active', LATER)).toMatchObject({
        error: { code: 'products.variant_archived' },
      });
      expect(product.changeVariantStatus('v-2', 'archived', LATER)).toMatchObject({
        error: { code: 'products.last_variant' },
      });
      expect(product.changeVariantStatus('nope', 'archived', LATER)).toMatchObject({
        error: { code: 'products.variant_not_found' },
      });
    });
  });
});

describe('VariantPrice', () => {
  function price(overrides: Partial<VariantPriceProps> = {}): VariantPrice {
    return VariantPrice.restore({
      variantId: 'v-1',
      variantStatus: 'active',
      taxCategory: 'gravado',
      priceListId: 'pl-1',
      priceListCode: 'DEFAULT',
      currency: 'PEN',
      priceCents: 5990,
      compareAtPriceCents: null,
      minimumPriceCents: null,
      recentHistory: [
        {
          priceCents: 5990,
          compareAtPriceCents: null,
          validFrom: new Date(NOW.getTime() - 60 * DAY_MS),
          validTo: null,
        },
      ],
      variantVersion: 3,
      ...overrides,
    });
  }
  const change = { compareAtPriceCents: null, minimumPriceCents: null, changedBy: 'u-1', at: NOW };

  it('cambia el precio y deja el cambio pendiente para el historial', () => {
    const current = price();
    expect(current.nextVersion).toBe(4);
    expect(
      unwrap(
        current.change({
          ...change,
          priceCents: 4990,
          compareAtPriceCents: 5990,
          minimumPriceCents: 3000,
          reason: ' Campaña ',
        }),
      ),
    ).toBe(true);
    expect(current.priceCents).toBe(4990);
    expect(current.pendingChange).toEqual({
      priceCents: 4990,
      compareAtPriceCents: 5990,
      minimumPriceCents: 3000,
      reason: 'Campaña',
      changedBy: 'u-1',
      at: NOW,
    });
    const [event] = current.pullDomainEvents();
    expect(event).toBeInstanceOf(VariantPriceChanged);
    expect(current.snapshot()).toMatchObject({ priceCents: 4990, compareAtPriceCents: 5990 });
  });

  it('no registra nada si el precio no cambia', () => {
    const current = price();
    expect(unwrap(current.change({ ...change, priceCents: 5990 }))).toBe(false);
    expect(current.pendingChange).toBeNull();
    expect(current.pullDomainEvents()).toEqual([]);
  });

  it('fija el primer precio de una variante sin precio', () => {
    const current = price({ priceCents: null, recentHistory: [] });
    expect(unwrap(current.change({ ...change, priceCents: 1000 }))).toBe(true);
    expect(current.variantId).toBe('v-1');
  });

  it.each([
    ['precio cero', { priceCents: 0 }, 'products.invalid_price'],
    ['precio con decimales', { priceCents: 10.5 }, 'products.invalid_price'],
    [
      'mínimo mayor al precio',
      { priceCents: 5000, minimumPriceCents: 6000 },
      'products.invalid_minimum_price',
    ],
    ['mínimo negativo', { priceCents: 5000, minimumPriceCents: -1 }, 'products.invalid_minimum_price'],
    [
      'tachado menor al precio',
      { priceCents: 5000, compareAtPriceCents: 4000 },
      'products.invalid_compare_at_price',
    ],
    [
      'tachado nunca cobrado',
      { priceCents: 4990, compareAtPriceCents: 7990 },
      'products.compare_at_not_charged',
    ],
    ['motivo muy largo', { priceCents: 4000, reason: 'x'.repeat(251) }, 'products.invalid_price_reason'],
  ])('rechaza %s', (_label, overrides, code) => {
    expect(price().change({ ...change, ...overrides })).toMatchObject({
      ok: false,
      error: { code },
    });
  });

  it(`solo acepta como tachado un precio vigente en los últimos ${COMPARE_AT_LOOKBACK_DAYS} días`, () => {
    const history = [
      {
        priceCents: 9990,
        compareAtPriceCents: null,
        validFrom: new Date(NOW.getTime() - 90 * DAY_MS),
        validTo: new Date(NOW.getTime() - 31 * DAY_MS),
      },
      {
        priceCents: 7990,
        compareAtPriceCents: null,
        validFrom: new Date(NOW.getTime() - 31 * DAY_MS),
        validTo: new Date(NOW.getTime() - 10 * DAY_MS),
      },
      {
        priceCents: 5990,
        compareAtPriceCents: null,
        validFrom: new Date(NOW.getTime() - 10 * DAY_MS),
        validTo: null,
      },
    ];
    expect(
      price({ recentHistory: history }).change({ ...change, priceCents: 4990, compareAtPriceCents: 9990 }),
    ).toMatchObject({
      error: { code: 'products.compare_at_not_charged', details: { highestRecentPriceCents: 7990 } },
    });
    expect(
      price({ recentHistory: history }).change({ ...change, priceCents: 4990, compareAtPriceCents: 7990 }),
    ).toMatchObject({ ok: true });
    expect(
      price({ priceCents: null, recentHistory: [] }).change({
        ...change,
        priceCents: 100,
        compareAtPriceCents: 200,
      }),
    ).toMatchObject({
      error: { code: 'products.compare_at_not_charged' },
    });
  });

  it('no cambia el precio de una variante archivada', () => {
    expect(price({ variantStatus: 'archived' }).change({ ...change, priceCents: 100 })).toMatchObject({
      error: { code: 'products.variant_archived' },
    });
  });
});

describe('categorías y marcas', () => {
  it('normaliza códigos y nombres', () => {
    expect(unwrap(newCategory({ id: 'c', code: ' ropa-hombre ', name: ' Ropa   hombre ' }))).toEqual({
      id: 'c',
      code: 'ROPA-HOMBRE',
      name: 'Ropa hombre',
      parentId: null,
    });
    expect(unwrap(newBrand({ id: 'b', name: ' Marca  X ' }))).toEqual({ id: 'b', name: 'Marca X' });
  });

  it('rechaza datos inválidos', () => {
    expect(newCategory({ id: 'c', code: 'con espacio', name: 'X' })).toMatchObject({
      error: { code: 'products.invalid_category_code' },
    });
    expect(newCategory({ id: 'c', code: 'OK', name: ' ' })).toMatchObject({
      error: { code: 'products.invalid_category_name' },
    });
    expect(newBrand({ id: 'b', name: '' })).toMatchObject({ error: { code: 'products.invalid_brand_name' } });
  });
});

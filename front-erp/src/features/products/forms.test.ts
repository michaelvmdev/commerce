import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import { newProductFields, priceFields, productFields, referenceOptions, variantFields } from './forms';

const categories = [
  { id: 'c1', name: 'Ropa', code: 'ROPA' },
  { id: 'c2', name: 'Antigua', code: 'OLD', isActive: false },
];
const brands = [{ id: 'b1', name: 'Andina' }];

describe('product forms', () => {
  it('offers only active references, with their code', () => {
    expect(referenceOptions(categories)).toEqual([{ value: 'c1', label: 'Ropa (ROPA)' }]);
    expect(referenceOptions(brands)).toEqual([{ value: 'b1', label: 'Andina' }]);
  });

  it('builds the new product body with its variant lines', () => {
    const fields = newProductFields(categories, brands);
    const values = initialValues(fields);
    values.f0 = 'Polo';
    values.f1 = 'c1';
    const lines = values.f5 as Record<string, unknown>[];
    expect(lines).toHaveLength(1);
    Object.assign(lines[0] as object, { f0: 'POLO-M', f2: 'Talla: M', f5: '180' });
    expect(bodyOf(fields, values, {})).toEqual({
      name: 'Polo',
      categoryId: 'c1',
      kind: 'simple',
      variants: [{ sku: 'POLO-M', optionValues: { Talla: 'M' }, taxCategory: 'gravado', weightGrams: 180 }],
    });
  });

  it('prefills the product and variant edits without the sku', () => {
    const product = initialValues(productFields(categories, brands, { name: 'Polo', brandId: 'b1' }));
    expect(product).toMatchObject({ f0: 'Polo', f2: 'b1' });
    const variant = variantFields({ name: 'M', taxCategory: 'exonerado', weightGrams: 200 }, false);
    expect(variant.map((field) => field.name)).toEqual(['name', 'barcode', 'taxCategory', 'weightGrams']);
    expect(initialValues(variant)).toMatchObject({ f0: 'M', f2: 'exonerado', f3: '200' });
  });

  it('sends the price in céntimos', () => {
    const fields = priceFields({ priceCents: 4990, compareAtPriceCents: null });
    const values = initialValues(fields);
    expect(values.f0).toBe('49.90');
    values.f3 = 'Campaña';
    expect(bodyOf(fields, values, {})).toEqual({ priceCents: 4990, reason: 'Campaña' });
    expect(initialValues(priceFields(null)).f0).toBe('');
  });
});

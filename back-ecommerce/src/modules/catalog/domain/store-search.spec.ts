import {
  effectiveSort,
  prefixQuery,
  productAvailability,
  searchTerms,
  validatePriceRange,
  variantAvailability,
} from './store-search';

describe('Búsqueda de la tienda', () => {
  it('palabras sin tildes ni signos, en minúsculas, sin repetir y como mucho 8', () => {
    expect(searchTerms('  Camisetas de ALGODÓN, ñandú!  ')).toEqual(['camisetas', 'de', 'algodon', 'nandu']);
    expect(searchTerms('polo polo POLO')).toEqual(['polo']);
    expect(searchTerms("x' | y:* & !z")).toEqual(['x', 'y', 'z']);
    expect(searchTerms('¡¡!!')).toEqual([]);
    expect(searchTerms('a b c d e f g h i j')).toHaveLength(8);
    expect(searchTerms('x'.repeat(60))[0]).toHaveLength(40);
  });

  it('arma el tsquery con todas las palabras como prefijo', () => {
    expect(prefixQuery(['cami', 'algodon'])).toBe('cami:* & algodon:*');
  });

  it('ordena por relevancia solo si hay texto', () => {
    expect(effectiveSort(undefined, true)).toBe('relevance');
    expect(effectiveSort(undefined, false)).toBe('newest');
    expect(effectiveSort('relevance', false)).toBe('newest');
    expect(effectiveSort('price_desc', false)).toBe('price_desc');
  });

  it('el precio mínimo no puede superar al máximo', () => {
    expect(validatePriceRange(1000, 5000).ok).toBe(true);
    expect(validatePriceRange(undefined, 5000).ok).toBe(true);
    expect(validatePriceRange(5000, 5000).ok).toBe(true);
    expect(validatePriceRange(5001, 5000)).toMatchObject({
      ok: false,
      error: { code: 'catalog.invalid_price_range' },
    });
  });
});

describe('Disponibilidad', () => {
  it('sin proyección del ERP no se limita, igual que el carrito', () => {
    expect(variantAvailability(null)).toEqual({ status: 'in_stock', orderable: true, remaining: null });
  });

  it('«quedan N» solo con pocas unidades', () => {
    expect(variantAvailability({ availableQuantity: 3, status: 'low_stock', allowBackorder: false })).toEqual(
      {
        status: 'low_stock',
        orderable: true,
        remaining: 3,
      },
    );
    expect(variantAvailability({ availableQuantity: 40, status: 'in_stock', allowBackorder: false })).toEqual(
      {
        status: 'in_stock',
        orderable: true,
        remaining: null,
      },
    );
  });

  it('sin unidades: agotado, salvo que se acepten pedidos sin stock', () => {
    expect(
      variantAvailability({ availableQuantity: 0, status: 'out_of_stock', allowBackorder: false }),
    ).toEqual({
      status: 'out_of_stock',
      orderable: false,
      remaining: null,
    });
    expect(
      variantAvailability({ availableQuantity: -2, status: 'in_stock', allowBackorder: false }),
    ).toMatchObject({
      status: 'out_of_stock',
      orderable: false,
    });
    expect(
      variantAvailability({ availableQuantity: 0, status: 'out_of_stock', allowBackorder: true }),
    ).toEqual({
      status: 'backorder',
      orderable: true,
      remaining: null,
    });
    expect(
      variantAvailability({ availableQuantity: 0, status: 'preorder', allowBackorder: true }),
    ).toMatchObject({
      status: 'preorder',
      orderable: true,
    });
  });

  it('un estado agotado con unidades se corrige por las unidades', () => {
    expect(
      variantAvailability({ availableQuantity: 8, status: 'out_of_stock', allowBackorder: false }),
    ).toEqual({
      status: 'in_stock',
      orderable: true,
      remaining: null,
    });
  });

  it('la ficha toma el mejor estado de sus variantes a la venta', () => {
    const low = variantAvailability({ availableQuantity: 2, status: 'low_stock', allowBackorder: false });
    const out = variantAvailability({ availableQuantity: 0, status: 'out_of_stock', allowBackorder: false });
    const backorder = variantAvailability({
      availableQuantity: 0,
      status: 'backorder',
      allowBackorder: true,
    });
    expect(productAvailability([out, low])).toBe('low_stock');
    expect(productAvailability([out, backorder])).toBe('backorder');
    expect(productAvailability([out, variantAvailability(null)])).toBe('in_stock');
    expect(productAvailability([out])).toBe('out_of_stock');
    expect(productAvailability([])).toBe('out_of_stock');
  });
});

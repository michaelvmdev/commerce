import { describe, expect, it } from 'vitest';
import { poloProduct, variant } from '@/test/catalog-fixtures';
import { breadcrumbJsonLd, jsonLdScript, productJsonLd } from './json-ld';
import {
  availabilityLabel,
  categoryTrail,
  categoryTree,
  discountPercent,
  priceRangeLabel,
  ratingLabel,
} from './presentation';
import { filtersHref, hasFilters, parseCatalogFilters, searchQuery, solesToCents } from './query';
import { type CategoryView } from './types';
import {
  choose,
  findVariant,
  initialVariant,
  mediaFor,
  selectionOf,
  valueState,
  variantDescription,
} from './variants';

describe('filtros del listado', () => {
  it('lee la URL en español y la pasa al backend', () => {
    const filters = parseCatalogFilters({
      q: ' polo ',
      marca: ['andina,nike', 'andina', 'NO VALE'],
      min: '50',
      max: '10,5',
      stock: '1',
      oferta: '0',
      orden: 'price_asc',
      pagina: '3',
    });
    expect(filters).toEqual({
      q: 'polo',
      brands: ['andina', 'nike'],
      min: '50',
      max: '10,5',
      inStock: true,
      onSale: false,
      sort: 'price_asc',
      page: 3,
    });
    // Rango invertido: se ordena.
    expect(searchQuery(filters, 'polos')).toMatchObject({
      minPrice: 1050,
      maxPrice: 5000,
      category: 'polos',
      inStock: true,
      onSale: undefined,
      pageSize: 24,
    });
    expect(hasFilters(filters)).toBe(true);
  });

  it('ignora valores inválidos', () => {
    const filters = parseCatalogFilters({
      min: 'abc',
      max: '-1',
      orden: 'x',
      pagina: '9999',
      q: 'a'.repeat(150),
    });
    expect(filters.min).toBeUndefined();
    expect(filters.max).toBeUndefined();
    expect(filters.sort).toBeUndefined();
    expect(filters.page).toBe(500);
    expect(filters.q).toHaveLength(100);
    expect(hasFilters(filters)).toBe(false);
    expect(solesToCents('49.9')).toBe(4990);
    expect(solesToCents('1.234')).toBeUndefined();
    expect(solesToCents(undefined)).toBeUndefined();
  });

  it('arma los enlaces y vuelve a la página 1 al cambiar', () => {
    const filters = parseCatalogFilters({
      q: 'polo',
      marca: 'a',
      min: '1',
      max: '2',
      stock: '1',
      oferta: '1',
      pagina: '4',
    });
    expect(filtersHref('/productos', filters, { sort: 'name' })).toBe(
      '/productos?q=polo&marca=a&min=1&max=2&stock=1&oferta=1&orden=name',
    );
    expect(filtersHref('/productos', filters, { page: 2 })).toContain('pagina=2');
    expect(filtersHref('/productos', parseCatalogFilters({}))).toBe('/productos');
  });
});

describe('presentación', () => {
  it('textos de disponibilidad, precio y descuento', () => {
    expect(availabilityLabel('low_stock', 3)).toBe('Quedan 3 unidades');
    expect(availabilityLabel('low_stock', 1)).toBe('Queda 1 unidad');
    expect(availabilityLabel('low_stock')).toBe('Últimas unidades');
    expect(availabilityLabel('out_of_stock')).toBe('Agotado');
    expect(
      priceRangeLabel({ minCents: 100, maxCents: 100, compareAtPriceCents: null, currency: 'PEN' }),
    ).toMatch(/^S\/\s?1\.00$/);
    expect(
      priceRangeLabel({ minCents: 100, maxCents: 200, compareAtPriceCents: null, currency: 'PEN' }),
    ).toMatch(/^Desde S\//);
    expect(discountPercent({ priceCents: 3990, compareAtPriceCents: 4990, currency: 'PEN' })).toBe(20);
    expect(discountPercent({ priceCents: 3990, compareAtPriceCents: 3990, currency: 'PEN' })).toBeNull();
    expect(
      discountPercent({ minCents: 3990, maxCents: 3990, compareAtPriceCents: null, currency: 'PEN' }),
    ).toBeNull();
    expect(ratingLabel(4.25)).toMatch(/^4[.,]3$/);
  });

  it('árbol y migas de categorías', () => {
    const category = (id: string, parentId: string | null, slug: string, sortOrder = 0): CategoryView => ({
      id,
      parentId,
      name: slug,
      slug,
      path: parentId === null ? slug : `ropa/${slug}`,
      depth: parentId === null ? 0 : 1,
      sortOrder,
      description: null,
      seoTitle: null,
      seoDescription: null,
    });
    const all = [
      category('1', null, 'ropa'),
      category('2', '1', 'polos', 2),
      category('3', '1', 'casacas', 1),
      category('4', 'oculto', 'huerfana'),
    ];
    const tree = categoryTree(all);
    expect(tree.map((node) => node.slug)).toEqual(['ropa', 'huerfana']);
    expect(tree[0]?.children.map((node) => node.slug)).toEqual(['casacas', 'polos']);
    expect(categoryTrail(all, all[1] as CategoryView).map((item) => item.slug)).toEqual(['ropa', 'polos']);
  });
});

describe('variantes', () => {
  const product = poloProduct();

  it('elige la variante del enlace o la primera a la venta', () => {
    expect(initialVariant(product, 'am')?.id).toBe('am');
    expect(initialVariant(product, 'x')?.id).toBe('rm');
    expect(initialVariant(poloProduct({ variants: [] }), undefined)).toBeNull();
    expect(selectionOf(null)).toEqual({});
    expect(selectionOf(initialVariant(product, 'am'))).toEqual({ Color: 'Azul', Talla: 'M' });
  });

  it('busca la variante y el estado de cada valor', () => {
    expect(findVariant(product, { Color: 'Rojo', Talla: 'L' })?.id).toBe('rl');
    expect(findVariant(product, { Color: 'Rojo' })).toBeNull();
    expect(findVariant(product, { Color: 'Azul', Talla: 'L' })).toBeNull();
    const simple = poloProduct({ options: [], variants: [variant({ id: 'u' })] });
    expect(findVariant(simple, {})?.id).toBe('u');
    expect(valueState(product, { Color: 'Rojo', Talla: 'M' }, 'Talla', 'L')).toBe('unavailable');
    expect(valueState(product, { Color: 'Azul', Talla: 'M' }, 'Talla', 'L')).toBe('missing');
    expect(valueState(product, { Color: 'Rojo', Talla: 'L' }, 'Color', 'Azul')).toBe('missing');
    expect(valueState(product, { Color: 'Rojo' }, 'Talla', 'M')).toBe('available');
  });

  it('al elegir un valor sin esa combinación toma la más parecida', () => {
    expect(choose(product, { Color: 'Rojo', Talla: 'M' }, 'Talla', 'L')).toEqual({
      Color: 'Rojo',
      Talla: 'L',
    });
    expect(choose(product, { Color: 'Rojo', Talla: 'L' }, 'Color', 'Azul')).toEqual({
      Color: 'Azul',
      Talla: 'M',
    });
    expect(choose(product, { Color: 'Rojo' }, 'Color', 'Verde')).toEqual({ Color: 'Verde' });
  });

  it('ordena las imágenes por variante', () => {
    const azul = findVariant(product, { Color: 'Azul', Talla: 'M' });
    expect(mediaFor(product, azul).map((media) => media.id)).toEqual(['m2', 'm1']);
    expect(
      mediaFor(product, findVariant(product, { Color: 'Rojo', Talla: 'M' })).map((media) => media.id),
    ).toEqual(['m1', 'm2']);
    expect(mediaFor(product, null).map((media) => media.id)).toEqual(['m1', 'm2']);
    expect(variantDescription(azul ?? variant({ id: 'x' }))).toBe('Color: Azul · Talla: M');
  });
});

describe('JSON-LD', () => {
  it('producto con una oferta por variante y valoración', () => {
    const data = productJsonLd(poloProduct(), 'https://tienda.pe');
    expect(data).toMatchObject({
      '@type': 'Product',
      name: 'Polo básico',
      description: 'Polo de algodón.',
      url: 'https://tienda.pe/productos/polo-basico',
      image: ['https://tienda.pe/media/f2', 'https://tienda.pe/media/f1'],
      brand: { name: 'Andina' },
      aggregateRating: { ratingValue: '4.5', reviewCount: 2 },
    });
    expect(data.offers?.[1]).toMatchObject({
      sku: 'SKU-rl',
      price: '49.90',
      availability: 'https://schema.org/OutOfStock',
      url: 'https://tienda.pe/productos/polo-basico?variante=rl',
    });
    const single = productJsonLd(
      poloProduct({
        variants: [variant({ id: 'u', price: null })],
        media: [],
        brand: null,
        rating: { count: 0, average: null, histogram: { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 }, fit: null },
      }),
      'https://tienda.pe',
    );
    expect(single).not.toHaveProperty('offers');
    expect(single).not.toHaveProperty('image');
    expect(single).toHaveProperty('sku', 'SKU-u');
  });

  it('migas y escape del script', () => {
    expect(
      breadcrumbJsonLd([{ name: 'Polos', path: '/categorias/polos' }], 'https://tienda.pe')
        .itemListElement[0],
    ).toEqual({
      '@type': 'ListItem',
      position: 1,
      name: 'Polos',
      item: 'https://tienda.pe/categorias/polos',
    });
    expect(jsonLdScript({ a: '</script>' })).toBe('{"a":"\\u003c/script>"}');
  });
});

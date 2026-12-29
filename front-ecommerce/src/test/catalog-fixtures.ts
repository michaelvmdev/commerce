import { type ProductView, type VariantView } from '@/features/catalog/types';

export function variant(overrides: Partial<VariantView> & Pick<VariantView, 'id'>): VariantView {
  return {
    sku: `SKU-${overrides.id}`,
    title: null,
    optionValues: {},
    price: { priceCents: 4990, compareAtPriceCents: null, currency: 'PEN' },
    availability: { status: 'in_stock', remaining: null },
    purchasable: true,
    ...overrides,
  };
}

/** Polo con Color × Talla: Rojo/M, Rojo/L (agotado), Azul/M. */
export function poloProduct(overrides: Partial<ProductView> = {}): ProductView {
  return {
    id: 'p1',
    title: 'Polo básico',
    slug: 'polo-basico',
    subtitle: null,
    description: 'Polo de **algodón**.',
    brand: { name: 'Andina', slug: 'andina' },
    breadcrumb: [{ name: 'Polos', slug: 'polos' }],
    tags: [],
    seo: { title: 'Polo básico', description: null },
    warranty: null,
    options: [
      { name: 'Color', values: ['Rojo', 'Azul'] },
      { name: 'Talla', values: ['M', 'L'] },
    ],
    variants: [
      variant({ id: 'rm', optionValues: { Color: 'Rojo', Talla: 'M' } }),
      variant({
        id: 'rl',
        optionValues: { Color: 'Rojo', Talla: 'L' },
        availability: { status: 'out_of_stock', remaining: null },
        purchasable: false,
      }),
      variant({
        id: 'am',
        optionValues: { Color: 'Azul', Talla: 'M' },
        price: { priceCents: 3990, compareAtPriceCents: 4990, currency: 'PEN' },
      }),
    ],
    media: [
      { id: 'm2', url: '/api/v1/files/f2', altText: 'Azul', variantId: 'am', position: 1 },
      { id: 'm1', url: '/api/v1/files/f1', altText: 'General', variantId: null, position: 0 },
    ],
    price: { minCents: 3990, maxCents: 4990, compareAtPriceCents: 4990, currency: 'PEN' },
    availability: 'in_stock',
    rating: { count: 2, average: 4.5, histogram: { '1': 0, '2': 0, '3': 0, '4': 1, '5': 1 }, fit: null },
    ...overrides,
  };
}

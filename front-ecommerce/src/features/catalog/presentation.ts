import { formatMoney } from '@/lib/format';
import { type AvailabilityStatus, type CategoryView, type PriceRangeView, type PriceView } from './types';

export const AVAILABILITY_LABELS: Readonly<Record<AvailabilityStatus, string>> = {
  in_stock: 'Disponible',
  low_stock: 'Últimas unidades',
  backorder: 'Disponible a pedido',
  preorder: 'Preventa',
  out_of_stock: 'Agotado',
};

export function availabilityLabel(status: AvailabilityStatus, remaining: number | null = null): string {
  if (status === 'low_stock' && remaining !== null && remaining > 0) {
    return remaining === 1 ? 'Queda 1 unidad' : `Quedan ${remaining} unidades`;
  }
  return AVAILABILITY_LABELS[status];
}

/** Precio de un listado: «S/ 49.90» o «Desde S/ 49.90» si las variantes cuestan distinto. */
export function priceRangeLabel(price: PriceRangeView): string {
  const min = formatMoney(price.minCents, price.currency);
  return price.minCents === price.maxCents ? min : `Desde ${min}`;
}

/** Porcentaje de descuento frente al precio tachado (redondeado hacia abajo); null si no hay. */
export function discountPercent(price: PriceView | PriceRangeView): number | null {
  const current = 'priceCents' in price ? price.priceCents : price.minCents;
  const compare = price.compareAtPriceCents;
  if (compare === null || compare <= current || compare === 0) return null;
  return Math.floor(((compare - current) / compare) * 100);
}

export interface CategoryNode extends CategoryView {
  readonly children: readonly CategoryNode[];
}

/** Árbol de categorías publicado (por orden y nombre). */
export function categoryTree(categories: readonly CategoryView[]): CategoryNode[] {
  const byParent = new Map<string | null, CategoryView[]>();
  for (const category of categories) {
    const siblings = byParent.get(category.parentId) ?? [];
    siblings.push(category);
    byParent.set(category.parentId, siblings);
  }
  const build = (parentId: string | null): CategoryNode[] =>
    (byParent.get(parentId) ?? [])
      .toSorted((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'es'))
      .map((category) => ({ ...category, children: build(category.id) }));
  const ids = new Set(categories.map((category) => category.id));
  // Una categoría cuyo padre no llegó (oculto) se muestra en la raíz.
  const roots = categories.filter((category) => category.parentId !== null && !ids.has(category.parentId));
  return [...build(null), ...roots.map((category) => ({ ...category, children: build(category.id) }))];
}

/** Migas de una categoría según su `path` («ropa/polos»). */
export function categoryTrail(categories: readonly CategoryView[], category: CategoryView): CategoryView[] {
  const bySlug = new Map(categories.map((item) => [item.slug, item]));
  return category.path
    .split('/')
    .map((slug) => bySlug.get(slug))
    .filter((item): item is CategoryView => item !== undefined);
}

/** «4,3» con una decimal, como se lee en Perú. */
export function ratingLabel(average: number): string {
  return average.toLocaleString('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

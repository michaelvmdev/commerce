import { type MediaView, type ProductView, type VariantView } from './types';

export type Selection = Readonly<Record<string, string>>;

/** La variante pedida en `?variante=` (los feeds enlazan así), o la primera a la venta. */
export function initialVariant(product: ProductView, variantId: string | undefined): VariantView | null {
  return (
    product.variants.find((variant) => variant.id === variantId) ??
    product.variants.find((variant) => variant.purchasable) ??
    product.variants[0] ??
    null
  );
}

export function selectionOf(variant: VariantView | null): Selection {
  return variant === null ? {} : { ...variant.optionValues };
}

function matches(variant: VariantView, selection: Selection): boolean {
  return Object.entries(selection).every(([name, value]) => variant.optionValues[name] === value);
}

/** La variante que calza con todas las opciones elegidas (null si falta elegir alguna). */
export function findVariant(product: ProductView, selection: Selection): VariantView | null {
  if (product.options.some((option) => selection[option.name] === undefined)) {
    return product.options.length === 0 ? (product.variants[0] ?? null) : null;
  }
  return product.variants.find((variant) => matches(variant, selection)) ?? null;
}

export type ValueState = 'available' | 'unavailable' | 'missing';

/**
 * Estado de un valor de opción dadas las demás elegidas: `available` (hay una variante a la venta),
 * `unavailable` (existe pero no se puede comprar) o `missing` (no existe esa combinación).
 */
export function valueState(
  product: ProductView,
  selection: Selection,
  option: string,
  value: string,
): ValueState {
  const wanted = { ...selection, [option]: value };
  const candidates = product.variants.filter((variant) => matches(variant, wanted));
  if (candidates.length === 0) return 'missing';
  return candidates.some((variant) => variant.purchasable) ? 'available' : 'unavailable';
}

/**
 * Cambia una opción; si la combinación no existe, toma la variante más parecida que tenga ese
 * valor (así elegir «Rojo» no deja una talla imposible elegida).
 */
export function choose(product: ProductView, selection: Selection, option: string, value: string): Selection {
  const wanted = { ...selection, [option]: value };
  if (product.variants.some((variant) => matches(variant, wanted))) return wanted;
  const withValue = product.variants.filter((variant) => variant.optionValues[option] === value);
  const best = withValue.find((variant) => variant.purchasable) ?? withValue[0];
  return best === undefined ? wanted : { ...best.optionValues };
}

/** Imágenes de la variante primero, luego las generales (sin las de otras variantes si hay propias). */
export function mediaFor(product: ProductView, variant: VariantView | null): MediaView[] {
  const sorted = product.media.toSorted((a, b) => a.position - b.position);
  if (variant === null) return sorted;
  const own = sorted.filter((media) => media.variantId === variant.id);
  const general = sorted.filter((media) => media.variantId === null);
  return own.length > 0
    ? [...own, ...general]
    : [...general, ...sorted.filter((media) => media.variantId !== null)];
}

/** «Talla: M · Color: Rojo». */
export function variantDescription(variant: VariantView): string {
  return Object.entries(variant.optionValues)
    .map(([name, value]) => `${name}: ${value}`)
    .join(' · ');
}

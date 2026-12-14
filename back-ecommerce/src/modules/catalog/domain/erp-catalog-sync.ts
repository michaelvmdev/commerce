/**
 * Reglas para proyectar el maestro del ERP en el catálogo de la tienda (doc 17 §3.5, ADR 0003).
 * El ERP es dueño de SKU, opciones, peso, estado y precio; la tienda es dueña de la
 * presentación (título comercial, descripción, imágenes, SEO) y de la publicación.
 */

export type ErpItemStatus = 'active' | 'inactive' | 'archived';
export type PublicationStatus = 'draft' | 'published' | 'hidden' | 'archived';
export type ProductKind = 'simple' | 'variant' | 'bundle' | 'digital' | 'service' | 'gift_card' | 'gift_only';

export interface ErpVariantSnapshot {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly optionValues: Readonly<Record<string, string>>;
  readonly isSellable: boolean;
  readonly weightGrams: number | null;
  readonly status: ErpItemStatus;
}

export interface ErpProductSnapshot {
  readonly productId: string;
  readonly name: string;
  readonly kind: ProductKind;
  readonly status: ErpItemStatus;
  readonly variants: readonly ErpVariantSnapshot[];
  /** Versión del agregado en el ERP. */
  readonly version: number;
}

export interface CurrentProductState {
  readonly sourceVersion: number;
  readonly publicationStatus: PublicationStatus;
}

export type ProductSyncPlan =
  | { readonly kind: 'stale' }
  | {
      readonly kind: 'create' | 'update';
      readonly publicationStatus: PublicationStatus;
      /** Vendible si el producto y al menos una variante están activos y vendibles. */
      readonly isSellable: boolean;
      /** Nombres de las opciones en el orden en que aparecen ("Talla", "Color"). */
      readonly optionNames: readonly string[];
    };

/**
 * Decide qué hacer con una foto del producto del ERP. Los eventos traen el estado completo,
 * así que basta con descartar los atrasados (versión ≤ la aplicada) para tolerar reintentos
 * y desorden.
 */
export function planProductSync(
  current: CurrentProductState | null,
  snapshot: ErpProductSnapshot,
): ProductSyncPlan {
  if (current !== null && snapshot.version <= current.sourceVersion) return { kind: 'stale' };

  const isSellable =
    snapshot.status === 'active' &&
    snapshot.variants.some((variant) => variant.status === 'active' && variant.isSellable);
  const optionNames = [...new Set(snapshot.variants.flatMap((variant) => Object.keys(variant.optionValues)))];

  if (current === null) {
    // Toda ficha nace en borrador: merchandising completa descripción, fotos y SEO.
    return { kind: 'create', publicationStatus: 'draft', isSellable, optionNames };
  }
  // Si el ERP archiva el producto, la tienda lo oculta sola (doc 17 §3.5).
  const publicationStatus =
    snapshot.status === 'archived' && current.publicationStatus === 'published'
      ? 'hidden'
      : current.publicationStatus;
  return { kind: 'update', publicationStatus, isSellable, optionNames };
}

/** Un precio se aplica si no hay uno previo o si su versión es mayor. */
export function isNewerPrice(currentSourceVersion: number | null, incomingVersion: number): boolean {
  return currentSourceVersion === null || incomingVersion > currentSourceVersion;
}

const MAX_SLUG_LENGTH = 200;

/** "Polo Niño – Algodón 100%" → "polo-nino-algodon-100". */
export function slugify(text: string): string {
  const slug = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
  return slug === '' ? 'producto' : slug;
}

/** Alternativa cuando el slug ya está ocupado: sufijo estable tomado del id. */
export function disambiguatedSlug(base: string, productId: string): string {
  const suffix = productId.replace(/-/g, '').slice(-8);
  return `${base.slice(0, MAX_SLUG_LENGTH - suffix.length - 1)}-${suffix}`;
}

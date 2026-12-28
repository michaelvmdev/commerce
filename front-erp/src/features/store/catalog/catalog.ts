import type { LabelMap } from '@/lib/labels';

export const PUBLICATION: LabelMap = {
  draft: ['Borrador', 'secondary'],
  published: ['Publicado', 'success'],
  hidden: ['Oculto', 'warning'],
  archived: ['Archivado', 'outline'],
};

export const ERP_STATUS: LabelMap = {
  active: ['Activo en el ERP', 'outline'],
  inactive: ['Inactivo en el ERP', 'warning'],
  archived: ['Archivado en el ERP', 'destructive'],
};

export const CATEGORY_STATUS: LabelMap = {
  published: ['Publicada', 'success'],
  hidden: ['Oculta', 'outline'],
};

export const REQUIREMENTS: Record<string, string> = {
  sellable_in_erp: 'Que el producto esté activo y vendible en el ERP',
  price: 'Un precio en al menos una variante',
  image: 'Al menos una imagen',
  description: 'La descripción',
  primary_category: 'Una categoría principal publicada',
};

interface CategoryRef {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface ListingSummary {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly publicationStatus: string;
  readonly erpStatus: string;
  readonly mainImageUrl: string | null;
  readonly variantCount: number;
  readonly updatedAt: string;
}

export interface ListingDetail {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly subtitle: string | null;
  readonly description: string | null;
  readonly brand: { readonly id: string; readonly name: string } | null;
  readonly primaryCategory: CategoryRef | null;
  readonly secondaryCategories: readonly CategoryRef[];
  readonly tags: readonly string[];
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
  readonly warrantyMonths: number | null;
  readonly warrantyTerms: string | null;
  readonly publicationStatus: string;
  readonly publishedAt: string | null;
  readonly erpStatus: string;
  readonly isSellable: boolean;
  readonly variants: readonly {
    readonly id: string;
    readonly sku: string;
    readonly title: string | null;
    readonly optionValues: Readonly<Record<string, string>>;
    readonly erpStatus: string;
    readonly isSellable: boolean;
    readonly price: {
      readonly priceCents: number;
      readonly compareAtPriceCents: number | null;
      readonly currency: string;
    } | null;
  }[];
  readonly media: readonly {
    readonly id: string;
    readonly url: string;
    readonly altText: string;
    readonly variantId: string | null;
    readonly position: number;
  }[];
  readonly updatedAt: string;
  readonly version: number;
  readonly missingRequirements: readonly string[];
}

export interface StoreCategory {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly slug: string;
  readonly path: string;
  readonly depth: number;
  readonly sortOrder: number;
  readonly description: string | null;
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
  readonly status: string;
}

export interface StoreBrand {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

/** Ruta legible de una categoría con los nombres de sus padres («Ropa › Polos»). */
export function categoryTrail(category: StoreCategory, byId: ReadonlyMap<string, StoreCategory>): string {
  const names = [category.name];
  let parent = category.parentId ? byId.get(category.parentId) : undefined;
  while (parent !== undefined && names.length < 10) {
    names.unshift(parent.name);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  return names.join(' › ');
}

/** Opciones de categoría con la ruta completa (para elegir sin confundir nombres repetidos). */
export function categoryOptions(categories: readonly StoreCategory[]) {
  const byId = new Map(categories.map((category) => [category.id, category]));
  return categories.map((category) => ({ value: category.id, label: categoryTrail(category, byId) }));
}

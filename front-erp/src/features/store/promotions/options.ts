import type { StoreBrand, StoreCategory } from '@/features/store/catalog/catalog';
import { categoryOptions } from '@/features/store/catalog/catalog';
import type { ShippingMethod } from '@/features/store/shipping/shipping';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';
import type { PromotionFormOptions } from './promotions';

interface LegalSummary {
  readonly code: string;
  readonly title: string;
  readonly current: { readonly id: string; readonly versionNumber: number } | null;
  readonly scheduled: { readonly id: string; readonly versionNumber: number } | null;
}

interface SegmentRow {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
}

/**
 * Opciones del formulario de promociones. Cada lista sale de otra sección de la tienda: si la
 * persona no tiene ese permiso, queda vacía (el campo sigue aceptando el id a mano).
 */
export async function promotionFormOptions(permissions: readonly string[]): Promise<PromotionFormOptions> {
  const can = (permission: string) => hasPermission(permissions, permission);
  const [legal, categories, brands, segments, methods] = await Promise.all([
    can('ecommerce:content.write')
      ? loadOr(() => apiFetch<LegalSummary[]>('store', '/backoffice/content/legal-documents'), [])
      : [],
    can('ecommerce:catalog.write')
      ? loadOr(() => apiFetch<StoreCategory[]>('store', '/backoffice/catalog/categories'), [])
      : [],
    can('ecommerce:catalog.write')
      ? loadOr(() => apiFetch<StoreBrand[]>('store', '/backoffice/catalog/brands'), [])
      : [],
    can('ecommerce:customers.read')
      ? loadOr(
          () => apiFetch<Page<SegmentRow>>('store', '/backoffice/segments?active=true&pageSize=100'),
          null,
        )
      : null,
    can('ecommerce:shipping_rates.write')
      ? loadOr(() => apiFetch<ShippingMethod[]>('store', '/backoffice/shipping/methods'), [])
      : [],
  ]);
  return {
    terms: legal.flatMap((doc) =>
      [doc.current, doc.scheduled]
        .filter((version) => version !== null)
        .map((version) => ({ value: version.id, label: `${doc.title} (versión ${version.versionNumber})` })),
    ),
    targets: [
      ...categoryOptions(categories).map((option) => ({ ...option, label: `Categoría: ${option.label}` })),
      ...brands.map((brand) => ({ value: brand.id, label: `Marca: ${brand.name}` })),
    ],
    segments: (segments?.items ?? []).map((segment) => ({ value: segment.id, label: segment.name })),
    shippingMethods: methods.map((method) => ({ value: method.code, label: method.name })),
  };
}

/** Nombres de categorías y marcas por id, para mostrar los filtros de productos. */
export function targetNames(options: PromotionFormOptions): Map<string, string> {
  return new Map(options.targets.map((option) => [option.value, option.label]));
}

import type { PromotionRow } from '@/features/store/promotions/promotions';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';
import type { MarketingOptions, TemplateRow } from './marketing';

interface SegmentRow {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
}

/**
 * Plantillas de marketing, promociones por cupón (para el código personal de un paso) y segmentos.
 * Cada lista es de otra sección: sin su permiso queda vacía.
 */
export async function marketingOptions(permissions: readonly string[]): Promise<MarketingOptions> {
  const can = (permission: string) => hasPermission(permissions, permission);
  const [templates, promotions, segments] = await Promise.all([
    can('ecommerce:notifications.manage')
      ? loadOr(() => apiFetch<TemplateRow[]>('store', '/backoffice/notifications/templates'), [])
      : [],
    can('ecommerce:promotions.write')
      ? loadOr(() => apiFetch<Page<PromotionRow>>('store', '/backoffice/promotions?pageSize=100'), null)
      : null,
    can('ecommerce:customers.read')
      ? loadOr(
          () => apiFetch<Page<SegmentRow>>('store', '/backoffice/segments?active=true&pageSize=100'),
          null,
        )
      : null,
  ]);
  return {
    templates: templates
      .filter((template) => template.category === 'marketing')
      .map((template) => ({ value: template.code, label: template.name })),
    coupons: (promotions?.items ?? [])
      .filter((promotion) => promotion.trigger === 'coupon' && promotion.status !== 'archived')
      .map((promotion) => ({ value: promotion.id, label: `${promotion.name} (${promotion.code})` })),
    segments: (segments?.items ?? []).map((segment) => ({ value: segment.id, label: segment.name })),
  };
}

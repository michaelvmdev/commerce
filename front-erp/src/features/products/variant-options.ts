import type { ProductPageResponseDto } from '@/generated/erp/model';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';

/** SKUs activos y vendibles para elegir en una línea (los 100 primeros productos activos). */
export async function sellableVariantOptions(): Promise<{ value: string; label: string }[]> {
  const page = await loadOr(
    () =>
      apiFetch<ProductPageResponseDto>('erp', withQuery('/products', { status: 'active', pageSize: 100 })),
    null,
  );
  return (page?.items ?? []).flatMap((product) =>
    product.variants
      .filter((variant) => variant.status === 'active' && variant.isSellable)
      .map((variant) => ({ value: variant.id, label: `${variant.sku} · ${variant.name}` })),
  );
}

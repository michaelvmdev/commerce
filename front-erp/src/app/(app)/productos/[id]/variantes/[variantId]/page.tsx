import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { optionLabel } from '@/features/products/products';
import type { PriceHistoryResponseDto, ProductResponseDto } from '@/generated/erp/model';
import { formatDateTime, formatMoney } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Historial de precios' };

export default async function PriceHistoryPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string; readonly variantId: string }>;
}) {
  await requirePermission('erp:products.read');
  const { id, variantId } = await params;
  const product = await loadOrNotFound(() =>
    apiFetch<ProductResponseDto>('erp', `/products/${encodeURIComponent(id)}`),
  );
  const variant = product?.variants.find((item) => item.id === variantId);
  if (product === null || variant === undefined) notFound();
  const history = await apiFetch<PriceHistoryResponseDto[]>('erp', `/variants/${variant.id}/price-history`);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: `/productos/${product.id}`, label: product.name }}
        title={`Historial de precios · ${variant.sku}`}
        description={[variant.name, optionLabel(variant.optionValues)].filter(Boolean).join(' · ')}
      />
      <RecordTable
        rows={history}
        rowKey={(row) => row.validFrom}
        empty="Esta variante todavía no tiene precio."
        columns={[
          { header: 'Desde', cell: (row) => formatDateTime(row.validFrom) },
          { header: 'Hasta', cell: (row) => (row.validTo ? formatDateTime(row.validTo) : 'Vigente') },
          { header: 'Precio con IGV', align: 'right', cell: (row) => formatMoney(row.priceCents) },
          { header: 'Antes', align: 'right', cell: (row) => formatMoney(row.compareAtPriceCents) },
          { header: 'Motivo', cell: (row) => row.reason ?? '—' },
        ]}
      />
    </div>
  );
}

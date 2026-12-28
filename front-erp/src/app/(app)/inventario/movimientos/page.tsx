import type { Metadata } from 'next';
import { QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import type { Movement, Warehouse } from '@/features/inventory/inventory';
import { MovementsTable } from '@/features/inventory/movements-table';
import { sellableVariantOptions } from '@/features/products/variant-options';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Kardex' };

/** Fecha de Lima → instante: desde el inicio del día y hasta su final. */
const limaStart = (date: string | undefined) => (date ? `${date}T00:00:00-05:00` : undefined);
const limaEnd = (date: string | undefined) => (date ? `${date}T23:59:59.999-05:00` : undefined);

export default async function MovementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:inventory.read');
  const query = listQuery('/inventario/movimientos', await searchParams, [
    'variantId',
    'warehouseId',
    'from',
    'to',
  ]);
  const { values } = query;
  const [warehouses, variants, result] = await Promise.all([
    apiFetch<Warehouse[]>('erp', '/inventory/warehouses'),
    sellableVariantOptions({ sellableOnly: false }),
    apiFetch<Page<Movement>>(
      'erp',
      withQuery('/inventory/movements', {
        variantId: values.variantId,
        warehouseId: values.warehouseId,
        from: limaStart(values.from),
        to: limaEnd(values.to),
        page: query.page,
        pageSize: 50,
      }),
    ),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Kardex"
        description="Movimientos valorizados con el saldo y el costo promedio que dejó cada uno, como el registro de inventario permanente de SUNAT."
      />
      <QueryForm
        path="/inventario/movimientos"
        fields={[
          { name: 'variantId', label: 'SKU', type: 'select', options: variants },
          {
            name: 'warehouseId',
            label: 'Almacén',
            type: 'select',
            options: warehouses.map((warehouse) => ({ value: warehouse.id, label: warehouse.code })),
          },
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
      />
      <MovementsTable rows={result.items} showSku={values.variantId === undefined} />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}

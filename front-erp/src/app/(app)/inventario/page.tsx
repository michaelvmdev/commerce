import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DocumentActions } from '@/features/inventory/document-actions';
import { ONLINE_STATUS, type StockRow, type Warehouse, roundCents } from '@/features/inventory/inventory';
import { sellableVariantOptions } from '@/features/products/variant-options';
import { formatMoney } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Stock' };

export default async function StockPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  const user = await requirePermission('erp:inventory.read');
  const query = listQuery('/inventario', await searchParams, ['q', 'warehouseId', 'inStock']);
  const { values } = query;
  const canMove = hasPermission(user.permissions, 'erp:inventory.move');
  const canAdjust = hasPermission(user.permissions, 'erp:inventory.adjust');
  const [warehouses, result, variants] = await Promise.all([
    apiFetch<Warehouse[]>('erp', '/inventory/warehouses'),
    apiFetch<Page<StockRow>>(
      'erp',
      withQuery('/inventory/stock', {
        q: values.q,
        warehouseId: values.warehouseId,
        inStock: oneOf(values.inStock, ['true']),
        page: query.page,
        pageSize: 50,
      }),
    ),
    canMove || canAdjust ? sellableVariantOptions({ sellableOnly: false }) : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Stock"
        description="Existencias valorizadas al costo promedio de la empresa y lo que se ofrece en la tienda online."
        actions={<DocumentActions {...{ warehouses, variants, canMove, canAdjust }} />}
      />
      <QueryForm
        path="/inventario"
        fields={[
          { name: 'q', label: 'Buscar', placeholder: 'SKU o nombre' },
          {
            name: 'warehouseId',
            label: 'Almacén',
            type: 'select',
            options: warehouses.map((warehouse) => ({ value: warehouse.id, label: warehouse.code })),
          },
        ]}
        values={values}
        keep={{ inStock: values.inStock }}
      />
      <FilterChips
        label="Mostrar"
        options={[{ value: 'true', label: 'Solo con stock' }]}
        current={values.inStock}
        href={(inStock) => query.href({ inStock })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.variantId}
        empty="No hay SKUs con estos filtros."
        columns={[
          {
            header: 'SKU',
            cell: (row) => (
              <Link
                href={`/inventario/stock/${row.variantId}`}
                className="font-mono text-xs font-medium underline-offset-4 hover:underline"
              >
                {row.sku}
              </Link>
            ),
          },
          {
            header: 'Producto',
            cell: (row) => (
              <div className="grid">
                <span>{row.productName}</span>
                {row.name !== row.productName && (
                  <span className="text-xs text-muted-foreground">{row.name}</span>
                )}
              </div>
            ),
          },
          { header: 'Físico', align: 'right', cell: (row) => row.onHand },
          { header: 'Bloqueado', align: 'right', cell: (row) => row.blocked || '—' },
          { header: 'Reservado', align: 'right', cell: (row) => row.reserved + row.networkReserved || '—' },
          { header: 'En línea', align: 'right', cell: (row) => row.sellable },
          { header: 'Tienda', cell: (row) => <StatusBadge map={ONLINE_STATUS} value={row.status} /> },
          {
            header: 'Costo promedio',
            align: 'right',
            cell: (row) =>
              row.averageUnitCostCents === null
                ? '—'
                : formatMoney(roundCents(row.averageUnitCostCents) ?? 0),
          },
          {
            header: 'Valor',
            align: 'right',
            cell: (row) => <span className="tabular-nums">{formatMoney(Math.round(row.valueCents))}</span>,
          },
        ]}
      />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}

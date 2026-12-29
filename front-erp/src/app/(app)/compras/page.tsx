import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { sellableVariantOptions } from '@/features/products/variant-options';
import { activeSuppliers, activeWarehouseOptions, supplierOptions } from '@/features/purchasing/options';
import { ORDER_STATUS, type OrderRow, orderFields } from '@/features/purchasing/purchasing';
import { formatDate, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Órdenes de compra' };

export default async function PurchaseOrdersPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:purchasing.read');
  const query = listQuery('/compras', await searchParams, ['q', 'status']);
  const { values } = query;
  const canWrite = hasPermission(user.permissions, 'erp:purchasing.write');
  const [result, suppliers, warehouses, variants] = await Promise.all([
    apiFetch<Page<OrderRow>>(
      'erp',
      withQuery('/purchasing/orders', {
        q: values.q,
        status: oneOf(values.status, Object.keys(ORDER_STATUS)),
        page: query.page,
        pageSize: 25,
      }),
    ),
    canWrite ? activeSuppliers() : [],
    canWrite ? activeWarehouseOptions() : [],
    canWrite ? sellableVariantOptions({ sellableOnly: false }) : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Órdenes de compra"
        description="Órdenes en soles o dólares con IGV por línea, aprobadas por monto antes de enviarse al proveedor."
        actions={
          canWrite && (
            <ActionButton
              label="Nueva orden"
              title="Nueva orden de compra"
              description="Queda en borrador hasta que la envíes a aprobación."
              request={{ api: 'erp', path: '/purchasing/orders' }}
              fields={orderFields(supplierOptions(suppliers), warehouses, variants)}
              redirect="/compras/{id}"
              success="Orden creada"
            />
          )
        }
      />
      <QueryForm
        path="/compras"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'OC-000012, proveedor o documento' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(ORDER_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay órdenes con estos filtros."
        columns={[
          {
            header: 'Orden',
            cell: (row) => (
              <Link href={`/compras/${row.id}`} className="font-medium underline-offset-4 hover:underline">
                {row.number}
              </Link>
            ),
          },
          {
            header: 'Proveedor',
            cell: (row) => (
              <div className="grid">
                <span>{row.supplier.legalName}</span>
                <span className="text-xs text-muted-foreground">{row.supplier.documentNumber}</span>
              </div>
            ),
          },
          { header: 'Almacén', cell: (row) => row.warehouse.code },
          { header: 'Entrega', cell: (row) => (row.expectedAt ? formatDate(row.expectedAt) : '—') },
          { header: 'Estado', cell: (row) => <StatusBadge map={ORDER_STATUS} value={row.status} /> },
          { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents, row.currency) },
          { header: 'Creada', cell: (row) => formatDate(row.createdAt) },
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

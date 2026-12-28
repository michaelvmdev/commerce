import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DocumentActions } from '@/features/inventory/document-actions';
import {
  DOCUMENT_STATUS,
  DOCUMENT_TYPE,
  type DocumentSummary,
  type Warehouse,
} from '@/features/inventory/inventory';
import { sellableVariantOptions } from '@/features/products/variant-options';
import { formatDateTime } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Documentos de inventario' };

export default async function DocumentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:inventory.read');
  const query = listQuery('/inventario/documentos', await searchParams, ['type', 'status', 'warehouseId']);
  const { values } = query;
  const canMove = hasPermission(user.permissions, 'erp:inventory.move');
  const canAdjust = hasPermission(user.permissions, 'erp:inventory.adjust');
  const [warehouses, result, variants] = await Promise.all([
    apiFetch<Warehouse[]>('erp', '/inventory/warehouses'),
    apiFetch<Page<DocumentSummary>>(
      'erp',
      withQuery('/inventory/documents', {
        type: oneOf(values.type, Object.keys(DOCUMENT_TYPE)),
        status: oneOf(values.status, Object.keys(DOCUMENT_STATUS)),
        warehouseId: values.warehouseId,
        page: query.page,
        pageSize: 25,
      }),
    ),
    canMove || canAdjust ? sellableVariantOptions({ sellableOnly: false }) : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Documentos de inventario"
        description="Todo cambio de stock queda en un documento: saldos iniciales, ajustes, cambios de estado, ventas, compras y devoluciones."
        actions={<DocumentActions {...{ warehouses, variants, canMove, canAdjust }} />}
      />
      <QueryForm
        path="/inventario/documentos"
        fields={[
          {
            name: 'warehouseId',
            label: 'Almacén',
            type: 'select',
            options: warehouses.map((warehouse) => ({ value: warehouse.id, label: warehouse.code })),
          },
        ]}
        values={values}
        keep={{ type: values.type, status: values.status }}
      />
      <FilterChips
        label="Tipo"
        options={optionsOf(DOCUMENT_TYPE)}
        current={values.type}
        href={(type) => query.href({ type })}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(DOCUMENT_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay documentos con estos filtros."
        columns={[
          {
            header: 'Documento',
            cell: (row) => (
              <Link
                href={`/inventario/documentos/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.number}
              </Link>
            ),
          },
          { header: 'Tipo', cell: (row) => labelOf(DOCUMENT_TYPE, row.type) },
          { header: 'Almacén', cell: (row) => row.warehouseCode },
          { header: 'Referencia', cell: (row) => row.reference ?? '—' },
          { header: 'Líneas', align: 'right', cell: (row) => row.lineCount },
          { header: 'Unidades', align: 'right', cell: (row) => row.units },
          { header: 'Estado', cell: (row) => <StatusBadge map={DOCUMENT_STATUS} value={row.status} /> },
          { header: 'Fecha', cell: (row) => formatDateTime(row.occurredAt) },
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

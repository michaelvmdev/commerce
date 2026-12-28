import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { RECEIPT_STATUS, type ReturnReceiptRow } from '@/features/returns/returns';
import { formatDateTime } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Recepción de devoluciones' };

export default async function ReturnReceiptsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:sales.read');
  const query = listQuery('/devoluciones', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<ReturnReceiptRow>>(
    'erp',
    withQuery('/returns', {
      q: values.q,
      status: oneOf(values.status, Object.keys(RECEIPT_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Recepción de devoluciones"
        description="Devoluciones aprobadas en la tienda que llegan al almacén: se inspeccionan y lo aceptado vuelve al stock al costo con que salió."
      />
      <QueryForm
        path="/devoluciones"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'DEV-, pedido, cliente o correo' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(RECEIPT_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay devoluciones con estos filtros."
        columns={[
          {
            header: 'Recepción',
            cell: (row) => (
              <Link
                href={`/devoluciones/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.number}
              </Link>
            ),
          },
          {
            header: 'Pedido',
            cell: (row) => (
              <Link href={`/ventas/${row.salesOrderId}`} className="underline-offset-4 hover:underline">
                {row.salesOrderNumber}
              </Link>
            ),
          },
          { header: 'Cliente', cell: (row) => row.customerName },
          { header: 'Motivo', cell: (row) => row.reasonName },
          { header: 'Almacén', cell: (row) => row.warehouseName },
          { header: 'Unidades', align: 'right', cell: (row) => row.units },
          { header: 'Estado', cell: (row) => <StatusBadge map={RECEIPT_STATUS} value={row.status} /> },
          { header: 'Aprobada', cell: (row) => formatDateTime(row.approvedAt) },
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

import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { FILE_STATUS, type ImportFileRow, TRANSPORT, fileFields } from '@/features/customs/customs';
import { customsOptions } from '@/features/customs/options';
import { formatDate, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Importaciones' };

const STATUSES = ['open', 'liquidated', 'cancelled'] as const;

export default async function ImportFilesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:customs.read');
  const canManage = hasPermission(user.permissions, 'erp:customs.manage');
  const query = listQuery('/importaciones', await searchParams, ['q', 'status']);
  const status = oneOf(query.values.status, STATUSES);
  const [page, options] = await Promise.all([
    apiFetch<Page<ImportFileRow>>(
      'erp',
      withQuery('/customs/files', { q: query.values.q, status, page: query.page, pageSize: 20 }),
    ),
    canManage ? customsOptions(user.permissions) : null,
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Importaciones"
        description="Expedientes IMP- con sus OC del exterior, la DAM pagada, los gastos de facturas de proveedor y la liquidación que revaloriza el stock."
        actions={
          options && (
            <ActionButton
              label="Nuevo expediente"
              title="Nuevo expediente de importación"
              request={{ api: 'erp', path: '/customs/files' }}
              fields={fileFields(options)}
              redirect="/importaciones/{id}"
              success="Expediente abierto"
            />
          )
        }
      />
      <QueryForm
        path="/importaciones"
        values={query.values}
        keep={{ status }}
        fields={[
          { name: 'q', label: 'Buscar', placeholder: 'IMP-, documento de transporte, proveedor, DAM u OC' },
        ]}
      />
      <FilterChips
        label="Estado"
        options={STATUSES.map((value) => ({ value, label: labelOf(FILE_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(file) => file.id}
        empty="No hay expedientes con esos filtros."
        columns={[
          {
            header: 'Expediente',
            cell: (file) => (
              <div className="grid">
                <Link
                  href={`/importaciones/${file.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {file.number}
                </Link>
                <span className="text-xs text-muted-foreground">{formatDate(file.createdAt)}</span>
              </div>
            ),
          },
          { header: 'Proveedor', cell: (file) => file.supplier.legalName },
          {
            header: 'Transporte',
            cell: (file) =>
              [file.incoterm, labelOf(TRANSPORT, file.transportMode), file.transportDocument]
                .filter(Boolean)
                .join(' · '),
          },
          { header: 'Llegada', cell: (file) => formatDate(file.expectedArrival) },
          { header: 'OC', align: 'right', cell: (file) => file.orders },
          {
            header: 'Gastos por liquidar',
            align: 'right',
            cell: (file) => formatMoney(file.pendingCostsCents),
          },
          { header: 'Liquidado', align: 'right', cell: (file) => formatMoney(file.liquidatedCents) },
          { header: 'Estado', cell: (file) => <StatusBadge map={FILE_STATUS} value={file.status} /> },
        ]}
      />
      <Pagination
        page={page.page}
        pageSize={page.pageSize}
        total={page.total}
        href={(next) => query.href({ page: next })}
      />
    </div>
  );
}

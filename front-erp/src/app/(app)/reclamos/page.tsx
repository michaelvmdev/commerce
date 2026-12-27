import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DeadlineBadge } from '@/features/complaints/deadline-badge';
import { COMPLAINT_KIND, DEADLINE_FILTER, STORE_STATUS } from '@/features/complaints/labels';
import type { StoreComplaintSummary } from '@/features/complaints/types';
import { formatDate, formatDateTime } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { requirePermission } from '@/lib/server/guard';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Libro de Reclamaciones' };

const PAGE_SIZE = 25;

export default async function StoreComplaintsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:complaints.manage');
  const query = listQuery('/reclamos', await searchParams, ['status', 'kind', 'deadline', 'q']);
  const { values } = query;
  const result = await apiFetch<Page<StoreComplaintSummary>>(
    'store',
    withQuery('/backoffice/complaints', {
      status: oneOf(values.status, Object.keys(STORE_STATUS)),
      kind: oneOf(values.kind, Object.keys(COMPLAINT_KIND)),
      deadline: oneOf(values.deadline, Object.keys(DEADLINE_FILTER)),
      q: values.q,
      page: query.page,
      pageSize: PAGE_SIZE,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Libro de Reclamaciones"
        description="Hojas de la tienda: se responden dentro de 15 días hábiles. Las sin responder van primero."
        actions={
          <Link href="/reclamos/gestion" className="text-sm underline">
            Gestión interna
          </Link>
        }
      />
      <QueryForm
        path="/reclamos"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Código, nombre, correo o pedido' }]}
        values={values}
        keep={{ status: values.status, kind: values.kind, deadline: values.deadline }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(STORE_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <div className="flex flex-wrap gap-6">
        <FilterChips
          label="Tipo"
          options={optionsOf(COMPLAINT_KIND)}
          current={values.kind}
          href={(kind) => query.href({ kind })}
        />
        <FilterChips
          label="Plazo"
          options={optionsOf(DEADLINE_FILTER)}
          current={values.deadline}
          href={(deadline) => query.href({ deadline })}
        />
      </div>
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay hojas con estos filtros."
        columns={[
          {
            header: 'Hoja',
            cell: (row) => (
              <Link href={`/reclamos/${row.id}`} className="font-medium underline-offset-4 hover:underline">
                {row.code}
              </Link>
            ),
          },
          { header: 'Tipo', cell: (row) => COMPLAINT_KIND[row.kind]?.[0] ?? row.kind },
          {
            header: 'Consumidor',
            cell: (row) => (
              <div className="grid">
                <span>{row.consumerName}</span>
                <span className="text-xs text-muted-foreground">{row.consumerEmail}</span>
              </div>
            ),
          },
          { header: 'Pedido', cell: (row) => row.orderNumber ?? '—' },
          { header: 'Registrada', cell: (row) => formatDateTime(row.filedAt) },
          {
            header: 'Plazo',
            cell: (row) => (
              <div className="grid justify-items-start gap-1">
                <span className="text-xs text-muted-foreground">{formatDate(row.dueOn)}</span>
                <DeadlineBadge state={row.deadline} daysLeft={row.daysLeft} />
              </div>
            ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={STORE_STATUS} value={row.status} /> },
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

import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DeadlineBadge } from '@/features/complaints/deadline-badge';
import { CASE_STATUS, COMPLAINT_KIND, DEADLINE_FILTER } from '@/features/complaints/labels';
import type { CaseRow } from '@/features/complaints/types';
import { formatDate, formatDateTime } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Gestión de reclamos' };

const PAGE_SIZE = 25;
const ASSIGNEE = [
  { value: 'me', label: 'Míos' },
  { value: 'unassigned', label: 'Sin responsable' },
];

export default async function ComplaintCasesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:complaints.manage');
  const query = listQuery('/reclamos/gestion', await searchParams, [
    'status',
    'kind',
    'deadline',
    'assignee',
    'q',
  ]);
  const { values } = query;
  const result = await apiFetch<Page<CaseRow>>(
    'erp',
    withQuery('/complaints', {
      status: oneOf(values.status, Object.keys(CASE_STATUS)),
      kind: oneOf(values.kind, Object.keys(COMPLAINT_KIND)),
      deadline: oneOf(values.deadline, Object.keys(DEADLINE_FILTER)),
      assignee: oneOf(values.assignee, ['me', 'unassigned']),
      q: values.q,
      page: query.page,
      pageSize: PAGE_SIZE,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Gestión de reclamos"
        description="Bandeja interna del ERP: responsable e historial de acciones de cada hoja. La respuesta se registra en la hoja de la tienda."
      />
      <QueryForm
        path="/reclamos/gestion"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Código, consumidor, documento o pedido' }]}
        values={values}
        keep={{
          status: values.status,
          kind: values.kind,
          deadline: values.deadline,
          assignee: values.assignee,
        }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(CASE_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <div className="flex flex-wrap gap-6">
        <FilterChips
          label="Responsable"
          options={ASSIGNEE}
          current={values.assignee}
          href={(assignee) => query.href({ assignee })}
        />
        <FilterChips
          label="Plazo"
          options={optionsOf(DEADLINE_FILTER)}
          current={values.deadline}
          href={(deadline) => query.href({ deadline })}
        />
        <FilterChips
          label="Tipo"
          options={optionsOf(COMPLAINT_KIND)}
          current={values.kind}
          href={(kind) => query.href({ kind })}
        />
      </div>
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay casos con estos filtros."
        columns={[
          {
            header: 'Hoja',
            cell: (row) => (
              <Link
                href={`/reclamos/gestion/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.code}
              </Link>
            ),
          },
          { header: 'Tipo', cell: (row) => COMPLAINT_KIND[row.kind]?.[0] ?? row.kind },
          { header: 'Consumidor', cell: (row) => row.consumerName },
          {
            header: 'Responsable',
            cell: (row) => row.assignee?.name ?? <span className="text-muted-foreground">—</span>,
          },
          {
            header: 'Acciones',
            cell: (row) => (
              <div className="grid">
                <span>{row.actions}</span>
                {row.lastActionAt && (
                  <span className="text-xs text-muted-foreground">{formatDateTime(row.lastActionAt)}</span>
                )}
              </div>
            ),
          },
          {
            header: 'Plazo',
            cell: (row) => (
              <div className="grid justify-items-start gap-1">
                <span className="text-xs text-muted-foreground">{formatDate(row.dueOn)}</span>
                <DeadlineBadge state={row.deadline.state} daysLeft={row.deadline.daysLeft} />
              </div>
            ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={CASE_STATUS} value={row.status} /> },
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

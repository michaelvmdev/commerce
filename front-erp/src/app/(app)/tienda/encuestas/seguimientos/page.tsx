import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { FOLLOW_UP_STATUS, type FollowUpRow, aftersalesTabs } from '@/features/store/aftersales/aftersales';
import { FollowUpActions } from '@/features/store/aftersales/follow-up-actions';
import { formatDateTime } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Seguimientos de detractores' };

const VIEWS = [
  { value: 'open', label: 'Abiertos' },
  { value: 'overdue', label: 'Vencidos' },
  { value: 'mine', label: 'Míos' },
  { value: 'resolved', label: 'Resueltos' },
] as const;

export default async function FollowUpsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:feedback.manage');
  const query = listQuery('/tienda/encuestas/seguimientos', await searchParams, ['view']);
  const view = oneOf(
    query.values.view,
    VIEWS.map((item) => item.value),
  );
  const page = await apiFetch<Page<FollowUpRow>>(
    'store',
    withQuery('/backoffice/feedback/follow-ups', {
      status: view === 'resolved' ? 'resolved' : view === undefined ? undefined : 'open',
      overdue: view === 'overdue' ? 'true' : undefined,
      mine: view === 'mine' ? 'true' : undefined,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Postventa"
        description="Cada detractor abre un seguimiento: contactarlo en 48 h y registrar qué se hizo."
      />
      <LinkTabs label="Postventa" tabs={aftersalesTabs('followups', user.permissions)} />
      <FilterChips
        label="Vista"
        options={VIEWS}
        current={view}
        href={(value) => query.href({ view: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(followUp) => followUp.id}
        empty="No hay seguimientos con ese filtro."
        columns={[
          {
            header: 'Respuesta',
            cell: (followUp) => (
              <div className="grid max-w-sm">
                <Link
                  href={`/tienda/encuestas/respuestas/${followUp.responseId}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {followUp.score} · {followUp.surveyCode}
                </Link>
                {followUp.comment && <span className="line-clamp-2 text-xs">{followUp.comment}</span>}
              </div>
            ),
          },
          {
            header: 'Cliente',
            cell: (followUp) => (
              <div className="grid">
                <span>{followUp.email}</span>
                {followUp.orderNumber !== null && (
                  <span className="text-xs text-muted-foreground">Pedido N.º {followUp.orderNumber}</span>
                )}
              </div>
            ),
          },
          {
            header: 'Plazo',
            cell: (followUp) => (
              <span className={followUp.overdue ? 'text-destructive' : undefined}>
                {formatDateTime(followUp.dueAt)}
              </span>
            ),
          },
          {
            header: 'Responsable',
            cell: (followUp) =>
              followUp.assignedToStaffId === null
                ? 'Sin asignar'
                : followUp.assignedToStaffId === user.id
                  ? 'Yo'
                  : 'Otra persona',
          },
          {
            header: 'Estado',
            cell: (followUp) => <StatusBadge map={FOLLOW_UP_STATUS} value={followUp.status} />,
          },
          { header: '', cell: (followUp) => <FollowUpActions followUp={followUp} userId={user.id} /> },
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

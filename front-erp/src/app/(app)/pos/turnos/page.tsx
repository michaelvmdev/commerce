import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { type Register, SESSION_STATUS, type SessionRow, posTabs } from '@/features/pos/pos';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Turnos de caja' };

const STATUSES = ['open', 'closed'] as const;

export default async function SessionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:pos.read');
  const query = listQuery('/pos/turnos', await searchParams, ['status', 'registerId']);
  const status = oneOf(query.values.status, STATUSES);
  const registers = await apiFetch<Register[]>('erp', '/pos/registers');
  const registerId = oneOf(
    query.values.registerId,
    registers.map((register) => register.id),
  );
  const page = await apiFetch<Page<SessionRow>>(
    'erp',
    withQuery('/pos/sessions', { status, registerId, page: query.page, pageSize: 20 }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Punto de venta"
        description="Turnos de caja con su informe Z y el arqueo al cerrar."
      />
      <LinkTabs label="Punto de venta" tabs={posTabs('sessions')} />
      <QueryForm
        path="/pos/turnos"
        values={query.values}
        keep={{ status }}
        fields={[
          {
            name: 'registerId',
            label: 'Caja',
            type: 'select',
            options: registers.map((register) => ({
              value: register.id,
              label: `${register.code} · ${register.name}`,
            })),
          },
        ]}
      />
      <FilterChips
        label="Estado"
        options={STATUSES.map((value) => ({ value, label: labelOf(SESSION_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(session) => session.id}
        empty="No hay turnos con esos filtros."
        columns={[
          {
            header: 'Turno',
            cell: (session) => (
              <Link
                href={`/pos/turnos/${session.id}`}
                className="font-mono text-xs underline-offset-4 hover:underline"
              >
                {session.number}
              </Link>
            ),
          },
          { header: 'Caja', cell: (session) => session.registerCode },
          { header: 'Cajero', cell: (session) => session.cashierName },
          { header: 'Abierto', cell: (session) => formatDateTime(session.openedAt) },
          { header: 'Cerrado', cell: (session) => formatDateTime(session.closedAt) },
          {
            header: 'Diferencia',
            align: 'right',
            cell: (session) =>
              session.differenceCents === null ? '—' : formatMoney(session.differenceCents),
          },
          {
            header: 'Estado',
            cell: (session) => <StatusBadge map={SESSION_STATUS} value={session.status} />,
          },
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

import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CATEGORY,
  CHANNEL,
  PRIORITY,
  REGISTER_FIELDS,
  SLA_STATE,
  TICKET_STATUS,
  type TicketRow,
  supportTabs,
} from '@/features/store/support/support';
import { formatDateTime } from '@/lib/format';
import { type LabelMap, labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Atención al cliente' };

const STATUS_FILTER: LabelMap = {
  active: ['Activos'],
  open: ['Abiertos'],
  pending: ['Esperando al cliente'],
  solved: ['Resueltos'],
  closed: ['Cerrados'],
};
const ASSIGNEE_FILTER: LabelMap = { me: ['Míos'], unassigned: ['Sin responsable'] };
const DEADLINE_FILTER: LabelMap = { overdue: ['Vencidos'], due_soon: ['Por vencer'] };

export default async function SupportTicketsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:support.manage');
  const query = listQuery('/tienda/atencion', await searchParams, [
    'q',
    'status',
    'priority',
    'assignee',
    'deadline',
  ]);
  const { values } = query;
  const filters = {
    status: oneOf(values.status, Object.keys(STATUS_FILTER)),
    priority: oneOf(values.priority, Object.keys(PRIORITY)),
    assignee: oneOf(values.assignee, Object.keys(ASSIGNEE_FILTER)),
    deadline: oneOf(values.deadline, Object.keys(DEADLINE_FILTER)),
  };
  const page = await apiFetch<Page<TicketRow>>(
    'store',
    withQuery('/backoffice/support/tickets', { ...filters, q: values.q, page: query.page, pageSize: 20 }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Atención al cliente"
        description="Tickets por web, correo, WhatsApp y teléfono. Los abiertos van primero y, entre ellos, los que vencen antes."
        actions={
          <ActionButton
            label="Registrar ticket"
            title="Ticket por WhatsApp o teléfono"
            request={{ api: 'store', path: '/backoffice/support/tickets' }}
            fields={REGISTER_FIELDS}
            redirect="/tienda/atencion/{id}"
            success="Ticket registrado"
          />
        }
      />
      <LinkTabs label="Atención al cliente" tabs={supportTabs('tickets')} />
      <QueryForm
        path="/tienda/atencion"
        values={values}
        keep={filters}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Código, asunto, nombre, correo o pedido' }]}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(STATUS_FILTER)}
        current={filters.status}
        href={(status) => query.href({ status })}
      />
      <div className="flex flex-wrap gap-6">
        <FilterChips
          label="Prioridad"
          options={optionsOf(PRIORITY)}
          current={filters.priority}
          href={(priority) => query.href({ priority })}
        />
        <FilterChips
          label="Responsable"
          options={optionsOf(ASSIGNEE_FILTER)}
          current={filters.assignee}
          href={(assignee) => query.href({ assignee })}
        />
        <FilterChips
          label="Plazo"
          options={optionsOf(DEADLINE_FILTER)}
          current={filters.deadline}
          href={(deadline) => query.href({ deadline })}
        />
      </div>
      <RecordTable
        rows={page.items}
        rowKey={(ticket) => ticket.id}
        empty="No hay tickets con esos filtros."
        columns={[
          {
            header: 'Ticket',
            cell: (ticket) => (
              <div className="grid max-w-md">
                <Link
                  href={`/tienda/atencion/${ticket.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {ticket.subject}
                </Link>
                <span className="text-xs text-muted-foreground">
                  <span className="font-mono">{ticket.code}</span> · {labelOf(CHANNEL, ticket.channel)} ·{' '}
                  {labelOf(CATEGORY, ticket.category)}
                  {ticket.orderNumber !== null && ` · pedido ${ticket.orderNumber}`}
                </span>
              </div>
            ),
          },
          {
            header: 'Cliente',
            cell: (ticket) => (
              <div className="grid">
                <span>{ticket.requesterName}</span>
                <span className="text-xs text-muted-foreground">{ticket.requesterEmail}</span>
              </div>
            ),
          },
          { header: 'Prioridad', cell: (ticket) => <StatusBadge map={PRIORITY} value={ticket.priority} /> },
          {
            header: 'Primera respuesta',
            cell: (ticket) => <StatusBadge map={SLA_STATE} value={ticket.firstResponse.state} />,
          },
          {
            header: 'Resolución',
            cell: (ticket) => (
              <div className="grid gap-0.5">
                <StatusBadge map={SLA_STATE} value={ticket.resolution.state} />
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(ticket.resolution.dueAt)}
                </span>
              </div>
            ),
          },
          { header: 'Responsable', cell: (ticket) => ticket.assigneeName ?? '—' },
          { header: 'Estado', cell: (ticket) => <StatusBadge map={TICKET_STATUS} value={ticket.status} /> },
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

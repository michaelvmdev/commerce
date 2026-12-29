import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CHANNEL,
  DATA_REQUEST_STATUS,
  DATA_REQUEST_STATUSES,
  DATA_REQUEST_TYPE,
  DATA_REQUEST_TYPES,
  type DataRequestRow,
  NEW_DATA_REQUEST_FIELDS,
  customersTabs,
} from '@/features/store/customers/customers';
import { formatDate, formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Solicitudes ARCO' };

export default async function DataRequestsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:customers.data_requests');
  const query = listQuery('/tienda/clientes/solicitudes', await searchParams, [
    'q',
    'status',
    'type',
    'overdue',
  ]);
  const status = oneOf(query.values.status, DATA_REQUEST_STATUSES);
  const type = oneOf(query.values.type, DATA_REQUEST_TYPES);
  const overdue = oneOf(query.values.overdue, ['true'] as const);
  const page = await apiFetch<Page<DataRequestRow>>(
    'store',
    withQuery('/backoffice/data-requests', {
      q: query.values.q,
      status,
      type,
      overdue,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Clientes"
        description="Derechos ARCO de la Ley 29733: acceso, rectificación, cancelación y oposición, con su plazo legal en días hábiles."
        actions={
          <ActionButton
            label="Registrar solicitud"
            title="Solicitud recibida por otro canal"
            description="Por correo, teléfono o en tienda. El plazo legal corre desde hoy."
            request={{ api: 'store', path: '/backoffice/data-requests' }}
            fields={NEW_DATA_REQUEST_FIELDS}
            redirect="/tienda/clientes/solicitudes/{id}"
            success="Solicitud registrada"
          />
        }
      />
      <LinkTabs label="Clientes" tabs={customersTabs('requests', user.permissions)} />
      <QueryForm
        path="/tienda/clientes/solicitudes"
        values={query.values}
        keep={{ status, type, overdue }}
        fields={[{ name: 'q', label: 'Correo', placeholder: 'cliente@correo.pe' }]}
      />
      <div className="flex flex-wrap gap-4">
        <FilterChips
          label="Estado"
          options={DATA_REQUEST_STATUSES.map((value) => ({
            value,
            label: labelOf(DATA_REQUEST_STATUS, value),
          }))}
          current={status}
          href={(value) => query.href({ status: value })}
        />
        <FilterChips
          label="Derecho"
          options={DATA_REQUEST_TYPES.map((value) => ({ value, label: labelOf(DATA_REQUEST_TYPE, value) }))}
          current={type}
          href={(value) => query.href({ type: value })}
        />
        <FilterChips
          label="Plazo"
          options={[{ value: 'true', label: 'Vencidas' }]}
          current={overdue}
          href={(value) => query.href({ overdue: value })}
        />
      </div>
      <RecordTable
        rows={page.items}
        rowKey={(request) => request.id}
        empty="No hay solicitudes con esos filtros."
        columns={[
          {
            header: 'Titular',
            cell: (request) => (
              <Link
                href={`/tienda/clientes/solicitudes/${request.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {request.email}
              </Link>
            ),
          },
          {
            header: 'Derecho',
            cell: (request) => <StatusBadge map={DATA_REQUEST_TYPE} value={request.type} />,
          },
          { header: 'Canal', cell: (request) => labelOf(CHANNEL, request.channel) },
          { header: 'Recibida', cell: (request) => formatDateTime(request.createdAt) },
          {
            header: 'Plazo',
            cell: (request) => (
              <span className={request.overdue ? 'font-medium text-destructive' : undefined}>
                {formatDate(request.dueOn)}
                {request.overdue ? ' (vencida)' : ''}
              </span>
            ),
          },
          {
            header: 'Estado',
            cell: (request) => <StatusBadge map={DATA_REQUEST_STATUS} value={request.status} />,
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

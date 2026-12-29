import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  type NotificationLog,
  SEND_STATUS,
  SEND_STATUSES,
  type TemplateRow,
  marketingTabs,
} from '@/features/store/marketing/marketing';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Envíos de correo' };

export default async function NotificationLogPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:notifications.manage');
  const query = listQuery('/tienda/marketing/envios', await searchParams, [
    'recipient',
    'status',
    'template',
  ]);
  const status = oneOf(query.values.status, SEND_STATUSES);
  const templates = await apiFetch<TemplateRow[]>('store', '/backoffice/notifications/templates');
  const template = oneOf(
    query.values.template,
    templates.map((item) => item.code),
  );
  const page = await apiFetch<Page<NotificationLog>>(
    'store',
    withQuery('/backoffice/notifications/log', {
      recipient: query.values.recipient,
      status,
      template,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader title="Marketing" description="Registro de cada correo con su estado ante el proveedor." />
      <LinkTabs label="Marketing" tabs={marketingTabs('log', user.permissions)} />
      <QueryForm
        path="/tienda/marketing/envios"
        values={query.values}
        keep={{ status }}
        fields={[
          { name: 'recipient', label: 'Destinatario', placeholder: 'cliente@correo.pe' },
          {
            name: 'template',
            label: 'Plantilla',
            type: 'select',
            options: templates.map((item) => ({ value: item.code, label: item.name })),
          },
        ]}
      />
      <FilterChips
        label="Estado"
        options={SEND_STATUSES.map((value) => ({ value, label: labelOf(SEND_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(log) => log.id}
        empty="No hay envíos con esos filtros."
        columns={[
          {
            header: 'Correo',
            cell: (log) => (
              <div className="grid max-w-sm">
                <Link
                  href={`/tienda/marketing/envios/${log.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {log.subject ?? log.template ?? 'Sin asunto'}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{log.template ?? '—'}</span>
              </div>
            ),
          },
          { header: 'Destinatario', cell: (log) => log.recipient },
          { header: 'En cola', cell: (log) => formatDateTime(log.queuedAt) },
          { header: 'Intentos', align: 'right', cell: (log) => log.attempts },
          {
            header: 'Estado',
            cell: (log) => (
              <span className="grid">
                <StatusBadge map={SEND_STATUS} value={log.status} />
                {(log.error ?? log.suppressedReason) && (
                  <span className="text-xs text-muted-foreground">{log.error ?? log.suppressedReason}</span>
                )}
              </span>
            ),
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

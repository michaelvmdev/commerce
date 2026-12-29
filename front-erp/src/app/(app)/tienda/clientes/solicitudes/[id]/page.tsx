import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { DownloadLink } from '@/components/download-link';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import {
  CHANNEL,
  DATA_REQUEST_STATUS,
  DATA_REQUEST_TYPE,
  type DataRequest,
  closeDataRequestFields,
} from '@/features/store/customers/customers';
import { formatDate, formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Solicitud ARCO' };

export default async function DataRequestPage({ params }: { readonly params: Promise<{ id: string }> }) {
  await requirePermission('ecommerce:customers.data_requests');
  const { id } = await params;
  const request = await loadOrNotFound(() =>
    apiFetch<DataRequest>('store', `/backoffice/data-requests/${id}`),
  );
  if (request === null) notFound();
  const path = `/backoffice/data-requests/${request.id}`;
  const versioned = { version: request.version };
  const open = request.status === 'received' || request.status === 'in_progress';

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`${labelOf(DATA_REQUEST_TYPE, request.type)}: ${request.email}`}
        description={labelOf(CHANNEL, request.channel)}
        back={{ href: '/tienda/clientes/solicitudes', label: 'Solicitudes ARCO' }}
        badge={<StatusBadge map={DATA_REQUEST_STATUS} value={request.status} />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {request.type === 'access' && request.customerId !== null && (
              <DownloadLink api="store" path={`${path}/export`} label="Descargar sus datos" />
            )}
            {request.status === 'received' && (
              <ActionButton
                label="Empezar a atender"
                variant="outline"
                request={{ api: 'store', path: `${path}/start`, body: versioned }}
                success="Solicitud en atención"
              />
            )}
            {open && (
              <ActionButton
                label="Atender"
                title="Atender la solicitud"
                description={
                  request.type === 'cancellation'
                    ? 'Se anonimiza al titular: no se puede deshacer. Se conservan los comprobantes, consentimientos y reclamos.'
                    : 'Se envía la respuesta y se cierra.'
                }
                destructive={request.type === 'cancellation'}
                request={{ api: 'store', path: `${path}/complete`, body: versioned }}
                fields={closeDataRequestFields(request.type, 'complete')}
                success="Solicitud atendida"
              />
            )}
            {open && (
              <ActionButton
                label="Denegar"
                variant="destructive"
                title="Denegar la solicitud"
                request={{ api: 'store', path: `${path}/reject`, body: versioned }}
                fields={closeDataRequestFields(request.type, 'reject')}
                success="Solicitud denegada"
              />
            )}
          </div>
        }
      />
      <Section title="Solicitud">
        <DetailList
          columns={3}
          items={[
            ['Titular', request.email],
            ['Cuenta', request.customerId === null ? 'Sin cuenta con ese correo' : 'Con cuenta'],
            ['Recibida', formatDateTime(request.createdAt)],
            [
              'Plazo legal',
              <span key="d" className={request.overdue ? 'text-destructive' : undefined}>
                {formatDate(request.dueOn)}
                {request.overdue ? ' (vencida)' : ''}
              </span>,
            ],
            request.completedAt !== null && ['Cerrada', formatDateTime(request.completedAt)],
          ]}
        />
        {request.details && <p className="mt-3 text-sm whitespace-pre-wrap">{request.details}</p>}
      </Section>
      {request.response && (
        <Section title={request.status === 'rejected' ? 'Motivo de la denegación' : 'Respuesta'}>
          <p className="text-sm whitespace-pre-wrap">{request.response}</p>
        </Section>
      )}
    </div>
  );
}

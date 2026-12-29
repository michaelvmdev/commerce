import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { type NotificationLog, SEND_STATUS } from '@/features/store/marketing/marketing';
import { formatDateTime } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Envío de correo' };

export default async function NotificationLogDetailPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  await requirePermission('ecommerce:notifications.manage');
  const { id } = await params;
  const log = await loadOrNotFound(() =>
    apiFetch<NotificationLog>('store', `/backoffice/notifications/log/${id}`),
  );
  if (log === null) notFound();

  return (
    <div className="grid gap-4">
      <PageHeader
        title={log.subject ?? 'Correo sin asunto'}
        description={`${log.template ?? 'Sin plantilla'} · ${log.recipient}`}
        back={{ href: '/tienda/marketing/envios', label: 'Envíos' }}
        badge={<StatusBadge map={SEND_STATUS} value={log.status} />}
        actions={
          log.resendable && (
            <ActionButton
              label="Reenviar"
              confirm={{
                title: 'Reenviar el correo',
                description:
                  'Sale un envío nuevo con las mismas variables y la versión vigente de la plantilla.',
              }}
              request={{ api: 'store', path: `/backoffice/notifications/log/${log.id}/resend`, noBody: true }}
              success="Correo reenviado"
            />
          )
        }
      />
      <Section title="Envío">
        <DetailList
          columns={3}
          items={[
            ['Canal', log.channel],
            ['Categoría', log.category === 'marketing' ? 'Marketing' : 'Transaccional'],
            ['Origen', log.sourceType ?? '—'],
            ['En cola', formatDateTime(log.queuedAt)],
            ['Enviado', formatDateTime(log.sentAt)],
            ['Entregado', formatDateTime(log.deliveredAt)],
            ['Abierto', formatDateTime(log.openedAt)],
            ['Clic', formatDateTime(log.clickedAt)],
            ['Rebotó', formatDateTime(log.bouncedAt)],
            ['Intentos', log.attempts],
            log.nextAttemptAt !== null && ['Próximo intento', formatDateTime(log.nextAttemptAt)],
            ['Proveedor', log.provider ?? '—'],
            log.providerMessageId !== null && ['Id del proveedor', log.providerMessageId],
            log.suppressedReason !== null && ['Suprimido por', log.suppressedReason],
            log.error !== null && ['Error', log.error],
          ]}
        />
      </Section>
      {log.variables && (
        <Section title="Variables">
          <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">
            {JSON.stringify(log.variables, null, 2)}
          </pre>
        </Section>
      )}
    </div>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import {
  CAMPAIGN_STATUS,
  type Campaign,
  SCHEDULE_FIELDS,
  TOPIC,
  campaignFields,
} from '@/features/store/marketing/marketing';
import { marketingOptions } from '@/features/store/marketing/options';
import { SendStatsList } from '@/features/store/marketing/send-stats';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Campaña de marketing' };

const SKIP_REASON: Record<string, string> = {
  no_consent: 'Sin consentimiento',
  topic_disabled: 'Desactivó el tema',
  suppressed: 'Dirección suprimida',
  frequency_cap: 'Tope semanal',
  customer_inactive: 'Cuenta inactiva',
  anonymized: 'Cuenta anonimizada',
};

export default async function CampaignPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('ecommerce:marketing.write');
  const { id } = await params;
  const campaign = await loadOrNotFound(() =>
    apiFetch<Campaign>('store', `/backoffice/marketing/campaigns/${id}`),
  );
  if (campaign === null) notFound();
  const options = await marketingOptions(user.permissions);
  const path = `/backoffice/marketing/campaigns/${campaign.id}`;
  const versioned = { version: campaign.version };
  const skips = Object.entries(campaign.skipReasons).filter(([, count]) => count > 0);

  return (
    <div className="grid gap-4">
      <PageHeader
        title={campaign.name}
        description={`${campaign.code} · plantilla ${campaign.templateCode}`}
        back={{ href: '/tienda/marketing/campanas', label: 'Campañas' }}
        badge={<StatusBadge map={CAMPAIGN_STATUS} value={campaign.status} />}
        actions={
          <div className="flex flex-wrap gap-2">
            {campaign.status === 'draft' && (
              <>
                <ActionButton
                  label="Editar"
                  variant="outline"
                  title={`Editar ${campaign.name}`}
                  description="Un contenido nuevo es una versión nueva de su plantilla."
                  request={{ api: 'store', method: 'PUT', path, body: versioned }}
                  fields={campaignFields(options, campaign)}
                  success="Campaña guardada"
                />
                <ActionButton
                  label="Programar"
                  title="Programar el envío"
                  request={{ api: 'store', path: `${path}/schedule`, body: versioned }}
                  fields={SCHEDULE_FIELDS}
                  success="Campaña programada"
                />
              </>
            )}
            {campaign.status === 'scheduled' && (
              <ActionButton
                label="Volver a borrador"
                variant="outline"
                request={{ api: 'store', path: `${path}/unschedule`, body: versioned }}
                success="Campaña en borrador"
              />
            )}
            {(campaign.status === 'scheduled' || campaign.status === 'sending') && (
              <ActionButton
                label="Cancelar"
                variant="destructive"
                confirm={{
                  title: 'Cancelar la campaña',
                  description: 'Lo ya enviado queda; los pendientes no reciben nada. No se puede reanudar.',
                }}
                request={{ api: 'store', path: `${path}/cancel`, body: versioned }}
                success="Campaña cancelada"
              />
            )}
            {hasPermission(user.permissions, 'ecommerce:notifications.manage') && (
              <Link
                href={`/tienda/marketing/plantillas/${campaign.templateCode}`}
                className="self-center text-sm underline-offset-4 hover:underline"
              >
                Ver la plantilla
              </Link>
            )}
          </div>
        }
      />
      <Section title="Envío">
        <DetailList
          columns={3}
          items={[
            ['Tema', labelOf(TOPIC, campaign.topic)],
            ['Segmento', campaign.segmentName ?? 'Todos los suscritos'],
            ['Programada', formatDateTime(campaign.scheduledAt)],
            ['Empezó', formatDateTime(campaign.startedAt)],
            ['Terminó', formatDateTime(campaign.sentAt)],
            campaign.cancelledAt !== null && ['Cancelada', formatDateTime(campaign.cancelledAt)],
            [
              'Destinatarios',
              `${campaign.recipientsCount}: ${campaign.recipients.sent} enviados, ${campaign.recipients.pending} pendientes, ${campaign.recipients.skipped} omitidos`,
            ],
            ...skips.map(([reason, count]) => [`Omitidos: ${SKIP_REASON[reason] ?? reason}`, count] as const),
          ]}
        />
      </Section>
      <Section title="Resultados">
        <SendStatsList stats={campaign.stats} />
      </Section>
      <Section title="Contenido" description={campaign.content.subject}>
        <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
          {campaign.content.bodyText}
        </pre>
      </Section>
    </div>
  );
}

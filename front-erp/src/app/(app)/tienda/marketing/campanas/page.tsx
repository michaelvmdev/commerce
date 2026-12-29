import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CAMPAIGN_STATUS,
  CAMPAIGN_STATUSES,
  type CampaignRow,
  TOPIC,
  campaignFields,
  marketingTabs,
} from '@/features/store/marketing/marketing';
import { marketingOptions } from '@/features/store/marketing/options';
import { formatDateTime } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr } from '@/lib/server/load';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Campañas de marketing' };

const TOPICS = ['offers', 'news', 'recommendations'] as const;

export default async function CampaignsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:marketing.write');
  const query = listQuery('/tienda/marketing/campanas', await searchParams, [
    'q',
    'status',
    'segmentId',
    'topic',
  ]);
  const status = oneOf(query.values.status, CAMPAIGN_STATUSES);
  const options = await marketingOptions(user.permissions);
  const segmentId = oneOf(
    query.values.segmentId,
    options.segments.map((option) => option.value),
  );
  const topic = oneOf(query.values.topic, TOPICS);
  const [page, audience] = await Promise.all([
    apiFetch<Page<CampaignRow>>(
      'store',
      withQuery('/backoffice/marketing/campaigns', {
        q: query.values.q,
        status,
        page: query.page,
        pageSize: 20,
      }),
    ),
    topic === undefined
      ? null
      : loadOr(
          () =>
            apiFetch<{ recipients: number }>(
              'store',
              withQuery('/backoffice/marketing/audience', { segmentId, topic }),
            ),
          null,
        ),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Marketing"
        description="Campañas a un segmento: a la hora programada se toma la foto de destinatarios (consentimiento, tema, segmento y sin supresión) y se envía por lotes respetando el tope semanal."
        actions={
          <ActionButton
            label="Nueva campaña"
            title="Nueva campaña"
            description="Nace en borrador; su contenido queda como una plantilla versionada."
            request={{ api: 'store', path: '/backoffice/marketing/campaigns' }}
            fields={campaignFields(options)}
            redirect="/tienda/marketing/campanas/{id}"
            success="Campaña creada"
          />
        }
      />
      <LinkTabs label="Marketing" tabs={marketingTabs('campaigns', user.permissions)} />
      <Section title="Audiencia" description="Cuántos recibirían hoy una campaña de ese segmento y tema.">
        <QueryForm
          path="/tienda/marketing/campanas"
          values={query.values}
          keep={{ status, q: query.values.q }}
          fields={[
            { name: 'segmentId', label: 'Segmento', type: 'select', options: options.segments },
            { name: 'topic', label: 'Tema', type: 'select', options: optionsOf(TOPIC) },
          ]}
        />
        {topic !== undefined && (
          <p className="mt-2 text-sm">
            {audience === null ? (
              'No se pudo calcular.'
            ) : (
              <strong>{audience.recipients} destinatarios hoy</strong>
            )}
          </p>
        )}
      </Section>
      <QueryForm
        path="/tienda/marketing/campanas"
        values={query.values}
        keep={{ status, segmentId, topic }}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Código o nombre' }]}
      />
      <FilterChips
        label="Estado"
        options={CAMPAIGN_STATUSES.map((value) => ({ value, label: labelOf(CAMPAIGN_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(campaign) => campaign.id}
        empty="No hay campañas."
        columns={[
          {
            header: 'Campaña',
            cell: (campaign) => (
              <div className="grid">
                <Link
                  href={`/tienda/marketing/campanas/${campaign.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {campaign.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{campaign.code}</span>
              </div>
            ),
          },
          { header: 'Tema', cell: (campaign) => labelOf(TOPIC, campaign.topic) },
          { header: 'Segmento', cell: (campaign) => campaign.segmentName ?? 'Todos' },
          {
            header: 'Envío',
            cell: (campaign) => formatDateTime(campaign.sentAt ?? campaign.startedAt ?? campaign.scheduledAt),
          },
          { header: 'Destinatarios', align: 'right', cell: (campaign) => campaign.recipientsCount },
          {
            header: 'Estado',
            cell: (campaign) => <StatusBadge map={CAMPAIGN_STATUS} value={campaign.status} />,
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

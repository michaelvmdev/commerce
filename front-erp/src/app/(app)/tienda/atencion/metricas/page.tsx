import type { Metadata } from 'next';
import { DetailList } from '@/components/detail-list';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import {
  CATEGORY,
  CHANNEL,
  type SupportMetrics,
  minutesText,
  supportTabs,
} from '@/features/store/support/support';
import { formatPercent, limaToday } from '@/lib/format';
import { type LabelMap, labelOf } from '@/lib/labels';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { param, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Métricas de atención' };

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function Breakdown({
  map,
  counts,
}: {
  readonly map: LabelMap;
  readonly counts: Readonly<Record<string, number>>;
}) {
  const rows = Object.entries(counts)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count);
  return (
    <RecordTable
      rows={rows}
      rowKey={(row) => row.key}
      empty="Sin tickets en el mes."
      columns={[
        { header: 'Valor', cell: (row) => labelOf(map, row.key) },
        { header: 'Tickets', align: 'right', cell: (row) => row.count },
      ]}
    />
  );
}

export default async function SupportMetricsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:support.manage');
  const requested = param(await searchParams, 'month');
  const month = requested && MONTH.test(requested) ? requested : limaToday().slice(0, 7);
  const metrics = await apiFetch<SupportMetrics>(
    'store',
    withQuery('/backoffice/support/metrics', { month }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Atención al cliente"
        description="Lo creado y resuelto en el mes, con los plazos cumplidos."
      />
      <LinkTabs label="Atención al cliente" tabs={supportTabs('metrics')} />
      <QueryForm
        path="/tienda/atencion/metricas"
        values={{ month: metrics.month }}
        fields={[{ name: 'month', label: 'Mes', type: 'month' }]}
      />
      <Section title={`Mes ${metrics.month}`}>
        <DetailList
          columns={3}
          items={[
            ['Creados', metrics.created],
            ['Resueltos', metrics.solved],
            ['Con primera respuesta', metrics.firstResponded],
            ['Primera respuesta en plazo', formatPercent(metrics.firstResponseOnTimePercent)],
            ['Resolución en plazo', formatPercent(metrics.resolutionOnTimePercent)],
            ['Mediana de primera respuesta', minutesText(metrics.medianFirstResponseMinutes)],
          ]}
        />
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Por tema">
          <Breakdown map={CATEGORY} counts={metrics.byCategory} />
        </Section>
        <Section title="Por canal">
          <Breakdown map={CHANNEL} counts={metrics.byChannel} />
        </Section>
      </div>
    </div>
  );
}

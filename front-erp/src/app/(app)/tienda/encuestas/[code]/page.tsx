import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { QueryForm } from '@/components/filters';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  SURVEY_TYPE,
  type Survey,
  type SurveyMetrics,
  THEME,
  scaleOf,
  scoreText,
} from '@/features/store/aftersales/aftersales';
import { formatDate, formatPercent } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import { param, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Métricas de la encuesta' };

export default async function SurveyMetricsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ code: string }>;
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:feedback.manage');
  const { code } = await params;
  const search = await searchParams;
  const from = param(search, 'from');
  const to = param(search, 'to');
  const surveys = await apiFetch<Survey[]>('store', '/backoffice/feedback/surveys');
  const survey = surveys.find((item) => item.code === code);
  if (survey === undefined) notFound();
  const metrics = await loadOrProblem(() =>
    apiFetch<SurveyMetrics>('store', withQuery(`/backoffice/feedback/surveys/${code}/metrics`, { from, to })),
  );
  const nps = survey.type === 'nps';

  return (
    <div className="grid gap-4">
      <PageHeader
        title={survey.name}
        description={`${survey.question} (${scaleOf(survey.type)})`}
        back={{ href: '/tienda/encuestas', label: 'Encuestas' }}
        badge={<StatusBadge map={SURVEY_TYPE} value={survey.type} />}
        actions={
          <Link
            href={`/tienda/encuestas/respuestas?survey=${survey.code}`}
            className="text-sm underline-offset-4 hover:underline"
          >
            Ver las respuestas
          </Link>
        }
      />
      <QueryForm
        path={`/tienda/encuestas/${survey.code}`}
        values={{ from, to }}
        fields={[
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
      />
      {!metrics.ok ? (
        <p className="text-sm text-destructive">{metrics.message}</p>
      ) : (
        <>
          <Section
            title={`Del ${formatDate(metrics.value.from)} al ${formatDate(metrics.value.to)}`}
            description="Siempre con la cantidad de respuestas: con pocas, el valor varía mucho."
          >
            <DetailList
              columns={4}
              items={[
                ['Resultado', scoreText(survey.type, metrics.value.total)],
                ['Respuestas', metrics.value.total.responses],
                ['Invitaciones', metrics.value.invitations],
                ['Tasa de respuesta', formatPercent(metrics.value.responseRate)],
                nps && [
                  'Promotores / pasivos / detractores',
                  `${metrics.value.total.promoters ?? 0} / ${metrics.value.total.passives ?? 0} / ${metrics.value.total.detractors ?? 0}`,
                ],
              ]}
            />
          </Section>
          <Section title="Por mes">
            <RecordTable
              rows={metrics.value.months}
              rowKey={(month) => month.month}
              empty="Sin respuestas en el periodo."
              columns={[
                { header: 'Mes', cell: (month) => month.month },
                { header: 'Respuestas', align: 'right', cell: (month) => month.responses },
                { header: 'Resultado', align: 'right', cell: (month) => scoreText(survey.type, month) },
                ...(nps
                  ? [
                      {
                        header: 'Promotores',
                        align: 'right' as const,
                        cell: (month: SurveyMetrics['months'][number]) => month.promoters ?? 0,
                      },
                      {
                        header: 'Detractores',
                        align: 'right' as const,
                        cell: (month: SurveyMetrics['months'][number]) => month.detractors ?? 0,
                      },
                    ]
                  : []),
              ]}
            />
          </Section>
          <Section title="Temas de los comentarios">
            <RecordTable
              rows={metrics.value.themes}
              rowKey={(theme) => theme.theme}
              empty="Ningún comentario clasificado."
              columns={[
                { header: 'Tema', cell: (theme) => labelOf(THEME, theme.theme) },
                { header: 'Comentarios', align: 'right', cell: (theme) => theme.count },
              ]}
            />
          </Section>
        </>
      )}
    </div>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  FOLLOW_UP_STATUS,
  NPS_CATEGORIES,
  NPS_CATEGORY,
  type Survey,
  type SurveyResponseRow,
  THEME,
  THEMES,
  aftersalesTabs,
} from '@/features/store/aftersales/aftersales';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Respuestas de encuestas' };

export default async function SurveyResponsesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:feedback.manage');
  const query = listQuery('/tienda/encuestas/respuestas', await searchParams, [
    'survey',
    'category',
    'theme',
    'withComment',
    'from',
    'to',
  ]);
  const surveys = await apiFetch<Survey[]>('store', '/backoffice/feedback/surveys');
  const survey = oneOf(
    query.values.survey,
    surveys.map((item) => item.code),
  );
  const category = oneOf(query.values.category, NPS_CATEGORIES);
  const theme = oneOf(query.values.theme, THEMES);
  const withComment = oneOf(query.values.withComment, ['true'] as const);
  const page = await apiFetch<Page<SurveyResponseRow>>(
    'store',
    withQuery('/backoffice/feedback/responses', {
      survey,
      category,
      theme,
      withComment,
      from: query.values.from,
      to: query.values.to,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader title="Postventa" description="Respuestas de las encuestas, las más recientes primero." />
      <LinkTabs label="Postventa" tabs={aftersalesTabs('responses', user.permissions)} />
      <QueryForm
        path="/tienda/encuestas/respuestas"
        values={query.values}
        keep={{ category, theme, withComment }}
        fields={[
          {
            name: 'survey',
            label: 'Encuesta',
            type: 'select',
            options: surveys.map((item) => ({ value: item.code, label: item.name })),
          },
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
      />
      <div className="flex flex-wrap gap-4">
        <FilterChips
          label="NPS"
          options={NPS_CATEGORIES.map((value) => ({ value, label: labelOf(NPS_CATEGORY, value) }))}
          current={category}
          href={(value) => query.href({ category: value })}
        />
        <FilterChips
          label="Tema"
          options={THEMES.map((value) => ({ value, label: labelOf(THEME, value) }))}
          current={theme}
          href={(value) => query.href({ theme: value })}
        />
        <FilterChips
          label="Comentario"
          options={[{ value: 'true', label: 'Con comentario' }]}
          current={withComment}
          href={(value) => query.href({ withComment: value })}
        />
      </div>
      <RecordTable
        rows={page.items}
        rowKey={(response) => response.id}
        empty="No hay respuestas con esos filtros."
        columns={[
          {
            header: 'Puntaje',
            cell: (response) => (
              <Link
                href={`/tienda/encuestas/respuestas/${response.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {response.score} · {response.surveyCode}
              </Link>
            ),
          },
          {
            header: 'Categoría',
            cell: (response) =>
              response.npsCategory === null ? (
                '—'
              ) : (
                <StatusBadge map={NPS_CATEGORY} value={response.npsCategory} />
              ),
          },
          {
            header: 'Comentario',
            cell: (response) => <span className="line-clamp-2 max-w-sm">{response.comment ?? '—'}</span>,
          },
          {
            header: 'Temas',
            cell: (response) => response.themes.map((value) => labelOf(THEME, value)).join(', ') || '—',
          },
          {
            header: 'Cliente',
            cell: (response) => (
              <div className="grid">
                <span>{response.email}</span>
                {response.orderNumber !== null && (
                  <span className="text-xs text-muted-foreground">Pedido N.º {response.orderNumber}</span>
                )}
              </div>
            ),
          },
          {
            header: 'Seguimiento',
            cell: (response) =>
              response.followUpStatus === null ? (
                '—'
              ) : (
                <StatusBadge map={FOLLOW_UP_STATUS} value={response.followUpStatus} />
              ),
          },
          { header: 'Fecha', cell: (response) => formatDateTime(response.respondedAt) },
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

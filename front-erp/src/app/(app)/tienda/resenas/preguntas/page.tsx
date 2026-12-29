import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  FLAG,
  QUESTION_STATUS,
  QUESTION_STATUSES,
  type QuestionRow,
  aftersalesTabs,
} from '@/features/store/aftersales/aftersales';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Preguntas de productos' };

const PENDING = [
  { value: 'unanswered', label: 'Sin responder' },
  { value: 'pendingAnswers', label: 'Respuestas por moderar' },
] as const;

export default async function QuestionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:reviews.moderate');
  const query = listQuery('/tienda/resenas/preguntas', await searchParams, ['q', 'status', 'pending']);
  const status = oneOf(query.values.status, QUESTION_STATUSES);
  const pending = oneOf(query.values.pending, ['unanswered', 'pendingAnswers'] as const);
  const page = await apiFetch<Page<QuestionRow>>(
    'store',
    withQuery('/backoffice/questions', {
      q: query.values.q,
      status,
      unanswered: pending === 'unanswered' ? 'true' : undefined,
      pendingAnswers: pending === 'pendingAnswers' ? 'true' : undefined,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Postventa"
        description="Preguntas de clientes con cuenta: la tienda responde y se publica al darla; las respuestas de compradores se moderan."
      />
      <LinkTabs label="Postventa" tabs={aftersalesTabs('questions', user.permissions)} />
      <QueryForm
        path="/tienda/resenas/preguntas"
        values={query.values}
        keep={{ status, pending }}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Producto, correo o texto' }]}
      />
      <div className="flex flex-wrap gap-4">
        <FilterChips
          label="Estado"
          options={QUESTION_STATUSES.map((value) => ({ value, label: labelOf(QUESTION_STATUS, value) }))}
          current={status}
          href={(value) => query.href({ status: value })}
        />
        <FilterChips
          label="Pendientes"
          options={PENDING}
          current={pending}
          href={(value) => query.href({ pending: value })}
        />
      </div>
      <RecordTable
        rows={page.items}
        rowKey={(question) => question.id}
        empty="No hay preguntas con esos filtros."
        columns={[
          {
            header: 'Pregunta',
            cell: (question) => (
              <Link
                href={`/tienda/resenas/preguntas/${question.id}`}
                className="line-clamp-2 max-w-md font-medium underline-offset-4 hover:underline"
              >
                {question.body}
              </Link>
            ),
          },
          { header: 'Producto', cell: (question) => question.productTitle },
          {
            header: 'Autor',
            cell: (question) => (
              <div className="grid">
                <span>{question.displayName}</span>
                <span className="text-xs text-muted-foreground">
                  {question.customerEmail ?? 'Cuenta eliminada'}
                </span>
              </div>
            ),
          },
          {
            header: 'Respuestas',
            cell: (question) =>
              `${question.answersCount}${question.pendingAnswers > 0 ? ` (${question.pendingAnswers} por moderar)` : ''}`,
          },
          {
            header: 'Alertas',
            cell: (question) => (
              <div className="flex flex-wrap gap-1">
                {question.flags.map((flag) => (
                  <StatusBadge key={flag} map={FLAG} value={flag} />
                ))}
              </div>
            ),
          },
          { header: 'Fecha', cell: (question) => formatDateTime(question.createdAt) },
          {
            header: 'Estado',
            cell: (question) => <StatusBadge map={QUESTION_STATUS} value={question.status} />,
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

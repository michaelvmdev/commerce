import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  FLAG,
  REVIEW_STATUS,
  REVIEW_STATUSES,
  type ReviewRow,
  aftersalesTabs,
  stars,
} from '@/features/store/aftersales/aftersales';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Reseñas' };

const RATINGS = ['1', '2', '3', '4', '5'] as const;

export default async function ReviewsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:reviews.moderate');
  const query = listQuery('/tienda/resenas', await searchParams, ['q', 'status', 'rating', 'reported']);
  const status = oneOf(query.values.status, REVIEW_STATUSES);
  const rating = oneOf(query.values.rating, RATINGS);
  const reported = oneOf(query.values.reported, ['true'] as const);
  const page = await apiFetch<Page<ReviewRow>>(
    'store',
    withQuery('/backoffice/reviews', {
      q: query.values.q,
      status,
      rating,
      reported,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Postventa"
        description="Reseñas de compradores: pendientes y reportadas primero. Se rechazan solo por la guía de contenido, nunca por ser negativas."
      />
      <LinkTabs label="Postventa" tabs={aftersalesTabs('reviews', user.permissions)} />
      <QueryForm
        path="/tienda/resenas"
        values={query.values}
        keep={{ status, rating, reported }}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Producto, correo o texto' }]}
      />
      <div className="flex flex-wrap gap-4">
        <FilterChips
          label="Estado"
          options={REVIEW_STATUSES.map((value) => ({ value, label: labelOf(REVIEW_STATUS, value) }))}
          current={status}
          href={(value) => query.href({ status: value })}
        />
        <FilterChips
          label="Estrellas"
          options={RATINGS.map((value) => ({ value, label: `${value} ★` }))}
          current={rating}
          href={(value) => query.href({ rating: value })}
        />
        <FilterChips
          label="Reportes"
          options={[{ value: 'true', label: 'Con reportes abiertos' }]}
          current={reported}
          href={(value) => query.href({ reported: value })}
        />
      </div>
      <RecordTable
        rows={page.items}
        rowKey={(review) => review.id}
        empty="No hay reseñas con esos filtros."
        columns={[
          {
            header: 'Reseña',
            cell: (review) => (
              <div className="grid max-w-md">
                <Link
                  href={`/tienda/resenas/${review.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  <span className="text-amber-500">{stars(review.rating)}</span>{' '}
                  {review.title ?? 'Sin título'}
                </Link>
                {review.excerpt && (
                  <span className="truncate text-xs text-muted-foreground">{review.excerpt}</span>
                )}
              </div>
            ),
          },
          { header: 'Producto', cell: (review) => review.productTitle },
          {
            header: 'Autor',
            cell: (review) => (
              <div className="grid">
                <span>{review.displayName}</span>
                <span className="text-xs text-muted-foreground">{review.customerEmail}</span>
              </div>
            ),
          },
          {
            header: 'Alertas',
            cell: (review) => (
              <div className="flex flex-wrap gap-1">
                {review.flags.map((flag) => (
                  <StatusBadge key={flag} map={FLAG} value={flag} />
                ))}
                {review.openReports > 0 && (
                  <span className="text-xs text-destructive">{review.openReports} reportes</span>
                )}
              </div>
            ),
          },
          { header: 'Fecha', cell: (review) => formatDateTime(review.editedAt ?? review.createdAt) },
          { header: 'Estado', cell: (review) => <StatusBadge map={REVIEW_STATUS} value={review.status} /> },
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

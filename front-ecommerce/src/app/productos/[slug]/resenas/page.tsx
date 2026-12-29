import type { Metadata } from 'next';
import Link from 'next/link';
import { Pagination } from '@/components/pagination';
import { REVIEW_SORTS, REVIEW_SORT_LABELS, productBySlug, productReviews } from '@/features/catalog/catalog';
import { Breadcrumbs } from '@/features/catalog/components/breadcrumbs';
import { RatingSummary } from '@/features/reviews/components/rating-summary';
import { ReviewList } from '@/features/reviews/components/review-list';
import { type SearchParams, hrefWith, oneOf, pageParam, param } from '@/lib/search-params';

type Props = { readonly params: Promise<{ slug: string }>; readonly searchParams: Promise<SearchParams> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const product = await productBySlug((await params).slug, '/resenas');
  return {
    title: `Reseñas de ${product.title}`,
    alternates: { canonical: `/productos/${product.slug}/resenas` },
  };
}

export default async function ReviewsPage({ params, searchParams }: Props) {
  const product = await productBySlug((await params).slug, '/resenas');
  const query = await searchParams;
  const sort = oneOf(param(query, 'orden'), REVIEW_SORTS) ?? 'helpful';
  const stars = Number(param(query, 'estrellas'));
  const rating = Number.isInteger(stars) && stars >= 1 && stars <= 5 ? stars : undefined;
  const page = pageParam(query);
  const reviews = await productReviews(product.slug, { page, pageSize: 20, sort, rating });
  const base = `/productos/${product.slug}/resenas`;
  const href = (change: { orden?: string; estrellas?: number; pagina?: number }) =>
    hrefWith(base, { orden: sort === 'helpful' ? undefined : sort, estrellas: rating, ...change });
  return (
    <>
      <Breadcrumbs
        items={[{ name: product.title, href: `/productos/${product.slug}` }, { name: 'Reseñas' }]}
      />
      <h1 className="mb-4 text-2xl font-semibold">Reseñas de {product.title}</h1>
      <RatingSummary
        summary={reviews.summary}
        hrefForRating={(value) =>
          hrefWith(base, { orden: sort === 'helpful' ? undefined : sort, estrellas: value })
        }
      />
      <nav aria-label="Ordenar reseñas" className="mt-6 flex flex-wrap gap-2 text-sm">
        {REVIEW_SORTS.map((value) => (
          <Link
            key={value}
            href={href({ orden: value === 'helpful' ? undefined : value, pagina: undefined })}
            aria-current={value === sort ? 'true' : undefined}
            className={`rounded-full border px-3 py-1 ${value === sort ? 'bg-primary text-primary-foreground' : 'hover:bg-accent'}`}
          >
            {REVIEW_SORT_LABELS[value]}
          </Link>
        ))}
        {rating !== undefined && (
          <Link
            href={href({ estrellas: undefined })}
            className="rounded-full border px-3 py-1 hover:bg-accent"
          >
            {rating} {rating === 1 ? 'estrella' : 'estrellas'} ✕
            <span className="sr-only"> quitar filtro</span>
          </Link>
        )}
      </nav>
      {reviews.items.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">No hay reseñas con este filtro.</p>
      ) : (
        <ReviewList reviews={reviews.items} />
      )}
      <Pagination
        page={reviews.page}
        pageSize={reviews.pageSize}
        total={reviews.total}
        hrefFor={(value) => href({ pagina: value })}
      />
    </>
  );
}

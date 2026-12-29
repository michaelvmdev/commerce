import type { Metadata } from 'next';
import Image from 'next/image';
import { MyReviewList } from '@/features/reviews/components/my-reviews';
import { ReviewFormView } from '@/features/reviews/components/review-form';
import { mediaUrl } from '@/lib/media';
import { param } from '@/lib/search-params';
import { shopFetch } from '@/lib/server/shop';
import { type CustomerReviewDto, type ReviewableProductDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Mis reseñas', robots: { index: false } };

export default async function MyReviewsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const chosen = param(await searchParams, 'producto');
  const [pending, reviews] = await Promise.all([
    shopFetch<ReviewableProductDto[]>('/customers/me/reviews/pending', { auth: 'required' }),
    shopFetch<CustomerReviewDto[]>('/customers/me/reviews', { auth: 'required' }),
  ]);
  const ordered = [...pending].sort((a, b) => (a.productId === chosen ? -1 : b.productId === chosen ? 1 : 0));
  const alreadyReviewed = chosen !== undefined && reviews.some((review) => review.productId === chosen);
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Mis reseñas</h1>
      {chosen !== undefined && !alreadyReviewed && !pending.some((item) => item.productId === chosen) && (
        <p className="rounded-md bg-muted p-3 text-sm">
          Puedes reseñar un producto cuando lo hayas recibido.
        </p>
      )}
      {ordered.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-semibold">Por reseñar</h2>
          <ul className="space-y-3">
            {ordered.map((item) => {
              const src = mediaUrl(item.imageUrl);
              return (
                <li key={item.productId} className="space-y-3 rounded-lg border p-4">
                  <details open={item.productId === chosen || ordered.length === 1}>
                    <summary className="flex cursor-pointer items-center gap-3 text-sm">
                      <span className="relative block size-12 shrink-0 overflow-hidden rounded bg-muted">
                        {src !== null && (
                          <Image src={src} alt="" fill sizes="48px" className="object-cover" />
                        )}
                      </span>
                      <span>
                        <span className="block font-medium">{item.productTitle}</span>
                        <span className="text-xs text-muted-foreground">Pedido N.º {item.orderNumber}</span>
                      </span>
                    </summary>
                    <div className="pt-4">
                      <ReviewFormView productId={item.productId} />
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <section className="space-y-3">
        <h2 className="font-semibold">Escritas</h2>
        <MyReviewList reviews={reviews} />
      </section>
    </div>
  );
}

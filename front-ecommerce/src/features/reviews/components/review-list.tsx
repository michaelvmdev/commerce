import { BadgeCheck } from 'lucide-react';
import { RatingStars } from '@/features/catalog/components/rating-stars';
import { formatDate } from '@/lib/format';
import { type PublicReviewDto } from '@/generated/store/model';
import { ASPECT_LABELS, FIT_LABELS } from '../labels';
import { ReviewActions } from './review-actions';

export function ReviewList({ reviews }: { readonly reviews: readonly PublicReviewDto[] }) {
  return (
    <ul className="divide-y">
      {reviews.map((review) => (
        <li key={review.id} className="space-y-2 py-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <RatingStars value={review.rating} />
            {review.title && <h3 className="font-medium">{review.title}</h3>}
          </div>
          <p className="text-xs text-muted-foreground">
            {review.displayName} · {formatDate(review.publishedAt)}
            {review.variantTitle && ` · ${review.variantTitle}`}
            {review.isVerifiedPurchase && (
              <span className="ml-2 inline-flex items-center gap-1 text-emerald-700">
                <BadgeCheck className="size-3.5" aria-hidden /> Compra verificada
              </span>
            )}
          </p>
          {review.body && <p className="text-sm whitespace-pre-line">{review.body}</p>}
          {(review.fit || review.aspects.length > 0 || review.wouldRecommend !== null) && (
            <ul className="flex flex-wrap gap-2 text-xs">
              {review.fit && <li className="rounded bg-muted px-2 py-0.5">{FIT_LABELS[review.fit]}</li>}
              {review.aspects.map((aspect) => (
                <li key={aspect.aspect} className="rounded bg-muted px-2 py-0.5">
                  {ASPECT_LABELS[aspect.aspect]}: {aspect.rating}/5
                </li>
              ))}
              {review.wouldRecommend !== null && (
                <li className="rounded bg-muted px-2 py-0.5">
                  {review.wouldRecommend ? 'Lo recomienda' : 'No lo recomienda'}
                </li>
              )}
            </ul>
          )}
          {review.response && (
            <div className="rounded-md border-l-4 border-primary bg-muted/50 p-3 text-sm">
              <p className="mb-1 text-xs font-medium">
                Respuesta de la tienda · {formatDate(review.response.at)}
              </p>
              <p className="whitespace-pre-line">{review.response.body}</p>
            </div>
          )}
          <ReviewActions reviewId={review.id} helpfulYes={review.helpfulYes} helpfulNo={review.helpfulNo} />
        </li>
      ))}
    </ul>
  );
}

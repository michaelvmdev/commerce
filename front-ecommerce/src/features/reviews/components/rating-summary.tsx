import Link from 'next/link';
import { RatingStars } from '@/features/catalog/components/rating-stars';
import { ratingLabel } from '@/features/catalog/presentation';
import { type RatingSummaryDto } from '@/generated/store/model';
import { FIT_LABELS } from '../labels';

/** Promedio, histograma (cada barra filtra por estrellas) y lo que dice la mayoría de la talla. */
export function RatingSummary({
  summary,
  hrefForRating,
}: {
  readonly summary: RatingSummaryDto;
  readonly hrefForRating?: (rating: number) => string;
}) {
  if (summary.count === 0 || summary.average === null) {
    return <p className="text-sm text-muted-foreground">Todavía no hay reseñas de este producto.</p>;
  }
  return (
    <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center">
      <div className="text-center">
        <p className="text-4xl font-semibold">{ratingLabel(summary.average)}</p>
        <RatingStars value={summary.average} size="md" />
        <p className="text-sm text-muted-foreground">
          {summary.count === 1 ? '1 reseña' : `${summary.count} reseñas`}
        </p>
      </div>
      <ul className="space-y-1 text-sm">
        {([5, 4, 3, 2, 1] as const).map((stars) => {
          const amount = summary.histogram[String(stars) as keyof typeof summary.histogram];
          const percent = Math.round((amount / summary.count) * 100);
          const label = `${stars} ${stars === 1 ? 'estrella' : 'estrellas'}`;
          const row = (
            <span className="flex items-center gap-2">
              <span className="w-20 shrink-0">{label}</span>
              <span className="h-2 flex-1 overflow-hidden rounded bg-muted" aria-hidden>
                <span className="block h-full bg-amber-400" style={{ width: `${percent}%` }} />
              </span>
              <span className="w-10 text-right tabular-nums text-muted-foreground">{amount}</span>
            </span>
          );
          return (
            <li key={stars}>
              {hrefForRating === undefined || amount === 0 ? (
                row
              ) : (
                <Link
                  href={hrefForRating(stars)}
                  className="block rounded hover:bg-accent"
                  aria-label={`Ver reseñas de ${label} (${amount})`}
                >
                  {row}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      {summary.fit?.verdict && (
        <p className="text-sm sm:col-span-2">
          <span className="font-medium">Talla:</span> la mayoría dice «{FIT_LABELS[summary.fit.verdict]}».
        </p>
      )}
    </div>
  );
}

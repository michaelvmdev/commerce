import { Star } from 'lucide-react';
import { cn } from '@commerce/ui/lib/utils';
import { ratingLabel } from '../presentation';

/** Estrellas de 0 a 5 (con media estrella) y el texto para lectores de pantalla. */
export function RatingStars({
  value,
  count,
  className,
  size = 'sm',
}: {
  readonly value: number;
  readonly count?: number;
  readonly className?: string;
  readonly size?: 'sm' | 'md';
}) {
  const rounded = Math.round(value * 2) / 2;
  const icon = size === 'md' ? 'size-5' : 'size-4';
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      <span className="flex" aria-hidden>
        {[1, 2, 3, 4, 5].map((position) => (
          <span key={position} className="relative">
            <Star className={cn(icon, 'text-muted-foreground/40')} />
            {rounded >= position - 0.5 && (
              <span
                className="absolute inset-0 overflow-hidden"
                style={{ width: rounded >= position ? '100%' : '50%' }}
              >
                <Star className={cn(icon, 'fill-amber-400 text-amber-400')} />
              </span>
            )}
          </span>
        ))}
      </span>
      <span className="sr-only">{ratingLabel(value)} de 5 estrellas</span>
      {count !== undefined && (
        <span className="text-xs text-muted-foreground">
          ({count}
          <span className="sr-only"> {count === 1 ? 'reseña' : 'reseñas'}</span>)
        </span>
      )}
    </span>
  );
}

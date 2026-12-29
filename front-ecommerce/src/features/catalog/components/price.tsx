import { formatMoney } from '@/lib/format';
import { cn } from '@commerce/ui/lib/utils';
import { discountPercent, priceRangeLabel } from '../presentation';
import { type PriceRangeView, type PriceView } from '../types';

/** Precio con IGV incluido y, si hay, el precio tachado y el % de descuento. */
export function Price({
  price,
  size = 'md',
  className,
}: {
  readonly price: PriceView | PriceRangeView | null;
  readonly size?: 'md' | 'lg';
  readonly className?: string;
}) {
  if (price === null) return <span className="text-sm text-muted-foreground">Precio no disponible</span>;
  const label =
    'priceCents' in price ? formatMoney(price.priceCents, price.currency) : priceRangeLabel(price);
  const percent = discountPercent(price);
  return (
    <div className={cn('flex flex-wrap items-baseline gap-x-2', className)}>
      <span className={cn('font-semibold', size === 'lg' ? 'text-2xl' : 'text-base')}>{label}</span>
      {price.compareAtPriceCents !== null && percent !== null && (
        <>
          <s className="text-sm text-muted-foreground">
            <span className="sr-only">Antes </span>
            {formatMoney(price.compareAtPriceCents, price.currency)}
          </s>
          <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-semibold text-destructive">
            -{percent}%
          </span>
        </>
      )}
    </div>
  );
}

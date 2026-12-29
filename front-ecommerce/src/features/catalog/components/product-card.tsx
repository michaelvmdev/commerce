import Image from 'next/image';
import Link from 'next/link';
import { mediaUrl } from '@/lib/media';
import { availabilityLabel } from '../presentation';
import { type ProductSummary } from '../types';
import { Price } from './price';
import { RatingStars } from './rating-stars';

export function ProductCard({
  product,
  priority = false,
}: {
  readonly product: ProductSummary;
  readonly priority?: boolean;
}) {
  const image = mediaUrl(product.image?.url);
  const soldOut = product.availability === 'out_of_stock';
  return (
    <article className="group relative flex flex-col overflow-hidden rounded-lg border bg-card">
      <div className="relative aspect-square bg-muted">
        {image === null ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            Sin imagen
          </div>
        ) : (
          <Image
            src={image}
            alt={product.image?.altText ?? product.title}
            fill
            sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
            className="object-cover transition group-hover:scale-[1.02]"
            priority={priority}
          />
        )}
        {soldOut && (
          <span className="absolute top-2 left-2 rounded bg-background/90 px-2 py-0.5 text-xs font-medium">
            Agotado
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        {product.brand && <p className="text-xs text-muted-foreground uppercase">{product.brand}</p>}
        <h3 className="line-clamp-2 text-sm font-medium">
          <Link href={`/productos/${product.slug}`} className="after:absolute after:inset-0">
            {product.title}
          </Link>
        </h3>
        {product.rating.count > 0 && product.rating.average !== null && (
          <RatingStars value={product.rating.average} count={product.rating.count} />
        )}
        <Price price={product.price} className="mt-auto pt-1" />
        {!soldOut && product.availability !== 'in_stock' && (
          <p className="text-xs text-muted-foreground">{availabilityLabel(product.availability)}</p>
        )}
      </div>
    </article>
  );
}

export function ProductGrid({ products }: { readonly products: readonly ProductSummary[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 lg:gap-4">
      {products.map((product, index) => (
        <li key={product.id}>
          <ProductCard product={product} priority={index < 4} />
        </li>
      ))}
    </ul>
  );
}

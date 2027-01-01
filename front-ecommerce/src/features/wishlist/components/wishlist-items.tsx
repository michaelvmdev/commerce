'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { cn } from '@commerce/ui/lib/utils';
import { addToCart } from '@/features/cart/add-to-cart';
import { ProductAlertForm } from '@/features/catalog/components/product-alert-form';
import { Price } from '@/features/catalog/components/price';
import { availabilityLabel } from '@/features/catalog/presentation';
import { notifyCartChanged } from '@/features/layout/use-session';
import { type WishlistItemDto } from '@/generated/store/model';
import { mediaUrl } from '@/lib/media';
import { moveWishlistItem, removeFromWishlist } from '../actions';
import { itemHref, priceDropLabel, variantLabel } from '../schema';

type ListRef = { readonly id: string; readonly name: string };

/**
 * Productos de una lista. `owner` (la del cliente) permite quitar, mover y pedir avisos; la
 * compartida solo muestra y agrega al carrito.
 */
export function WishlistItems({
  items,
  owner,
}: {
  readonly items: readonly WishlistItemDto[];
  readonly owner: { readonly wishlistId: string; readonly otherLists: readonly ListRef[] } | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  if (items.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        {owner === null
          ? 'Esta lista no tiene productos disponibles.'
          : 'Esta lista está vacía. Guarda productos con el corazón de cada ficha.'}
      </p>
    );

  function run(action: () => Promise<{ ok: boolean; message?: string }>, success: string) {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(result.message ?? 'Ocurrió un error. Intenta de nuevo.');
        return;
      }
      toast.success(success);
      router.refresh();
    });
  }

  return (
    <ul className="divide-y rounded-lg border">
      {items.map((item) => {
        const href = itemHref(item);
        const image = mediaUrl(item.product.imageUrl);
        const drop = priceDropLabel(item);
        const variant = variantLabel(item);
        const { status, remaining } = item.product.availability;
        return (
          <li key={item.variantId} className="flex flex-wrap gap-4 p-4" data-testid="wishlist-item">
            <div className="relative size-24 shrink-0 overflow-hidden rounded bg-muted">
              {image !== null && (
                <Image
                  src={image}
                  alt={item.product.imageAlt ?? item.product.productTitle}
                  fill
                  sizes="96px"
                  className="object-cover"
                />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              {href === null ? (
                <p className="font-medium">{item.product.productTitle}</p>
              ) : (
                <Link href={href} className="font-medium hover:underline">
                  {item.product.productTitle}
                </Link>
              )}
              {variant !== null && <p className="text-sm text-muted-foreground">{variant}</p>}
              {item.product.priceCents !== null ? (
                <Price
                  price={{
                    priceCents: item.product.priceCents,
                    compareAtPriceCents: item.product.compareAtPriceCents,
                    currency: 'PEN',
                  }}
                />
              ) : (
                <span className="text-sm text-muted-foreground">Precio no disponible</span>
              )}
              {drop !== null && <p className="text-sm font-medium text-emerald-700">{drop}</p>}
              <p
                className={cn('text-sm', item.product.purchasable ? 'text-emerald-700' : 'text-destructive')}
              >
                {!item.product.published
                  ? 'Ya no está a la venta'
                  : item.product.purchasable
                    ? availabilityLabel(status, remaining)
                    : status === 'out_of_stock'
                      ? 'Agotado'
                      : 'No disponible por ahora'}
              </p>
              {owner !== null && item.product.published && (
                <ProductAlertForm
                  key={`${item.variantId}-${item.product.purchasable}`}
                  kind={item.product.purchasable ? 'price-drop' : 'back-in-stock'}
                  variantId={item.variantId}
                  collapsed
                />
              )}
            </div>
            <div className="flex w-full flex-col gap-2 sm:w-44">
              {item.product.purchasable && (
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const result = await addToCart(item.variantId, 1);
                      if (!result.ok) {
                        toast.error(result.message);
                        return;
                      }
                      notifyCartChanged();
                      toast.success('Agregado al carrito', {
                        action: { label: 'Ver carrito', onClick: () => router.push('/carrito') },
                      });
                    })
                  }
                >
                  Agregar al carrito
                </Button>
              )}
              {owner !== null && owner.otherLists.length > 0 && (
                <div>
                  <label htmlFor={`mover-${item.variantId}`} className="sr-only">
                    Mover a otra lista
                  </label>
                  <select
                    id={`mover-${item.variantId}`}
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                    disabled={pending}
                    value=""
                    onChange={(event) => {
                      const target = event.target.value;
                      if (target === '') return;
                      run(
                        () => moveWishlistItem(owner.wishlistId, item.variantId, target),
                        'Producto movido',
                      );
                    }}
                  >
                    <option value="">Mover a…</option>
                    {owner.otherLists.map((list) => (
                      <option key={list.id} value={list.id}>
                        {list.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {owner !== null && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    run(() => removeFromWishlist(owner.wishlistId, item.variantId), 'Quitado de la lista')
                  }
                >
                  Quitar
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

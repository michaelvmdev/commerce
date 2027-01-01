'use client';

import { Minus, Plus } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { cn } from '@commerce/ui/lib/utils';
import { addToCart } from '@/features/cart/add-to-cart';
import { notifyCartChanged } from '@/features/layout/use-session';
import { WishlistButton } from '@/features/wishlist/components/wishlist-button';
import { availabilityLabel } from '../presentation';
import { type ProductView } from '../types';
import { type Selection, choose, findVariant, mediaFor, valueState } from '../variants';
import { Price } from './price';
import { ProductAlertForm } from './product-alert-form';
import { ProductGallery } from './product-gallery';

export function ProductBuyBox({
  product,
  initialSelection,
  header,
}: {
  readonly product: ProductView;
  readonly initialSelection: Selection;
  readonly header: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [selection, setSelection] = useState<Selection>(initialSelection);
  const [quantity, setQuantity] = useState(1);
  const [pending, startTransition] = useTransition();
  const variant = findVariant(product, selection);
  const media = mediaFor(product, variant);
  const status = variant?.availability.status ?? product.availability;

  function select(option: string, value: string) {
    const next = choose(product, selection, option, value);
    setSelection(next);
    const chosen = findVariant(product, next);
    if (chosen !== null && product.variants.length > 1) {
      router.replace(`${pathname}?variante=${chosen.id}`, { scroll: false });
    }
  }

  function add() {
    if (variant === null) return;
    startTransition(async () => {
      const result = await addToCart(variant.id, quantity);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      notifyCartChanged();
      toast.success('Agregado al carrito', {
        action: { label: 'Ver carrito', onClick: () => router.push('/carrito') },
      });
    });
  }

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <ProductGallery media={media} title={product.title} />
      <div className="space-y-5">
        {header}
        <Price price={variant?.price ?? product.price} size="lg" />
        <p className="text-xs text-muted-foreground">Precio con IGV incluido.</p>

        {product.options.map((option) => (
          <fieldset key={option.name}>
            <legend className="mb-2 text-sm font-medium">
              {option.name}:{' '}
              <span className="font-normal">{selection[option.name] ?? 'elige una opción'}</span>
            </legend>
            <div className="flex flex-wrap gap-2">
              {option.values.map((value) => {
                const state = valueState(product, selection, option.name, value);
                const active = selection[option.name] === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => select(option.name, value)}
                    className={cn(
                      'min-w-11 rounded-md border px-3 py-2 text-sm',
                      active ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent',
                      state !== 'available' && !active && 'text-muted-foreground line-through',
                    )}
                  >
                    {value}
                    {state !== 'available' && <span className="sr-only"> (agotado)</span>}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}

        <p
          className={cn(
            'text-sm font-medium',
            status === 'out_of_stock' ? 'text-destructive' : 'text-emerald-700',
          )}
          role="status"
        >
          {variant === null && product.options.length > 0
            ? 'Esta combinación no está disponible.'
            : availabilityLabel(status, variant?.availability.remaining ?? null)}
        </p>

        {variant?.purchasable === true ? (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-md border" role="group" aria-label="Cantidad">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Quitar una unidad"
                disabled={quantity <= 1}
                onClick={() => setQuantity((value) => Math.max(1, value - 1))}
              >
                <Minus className="size-4" aria-hidden />
              </Button>
              <span className="w-10 text-center tabular-nums" aria-live="polite">
                {quantity}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Agregar una unidad"
                disabled={quantity >= 99}
                onClick={() => setQuantity((value) => Math.min(99, value + 1))}
              >
                <Plus className="size-4" aria-hidden />
              </Button>
            </div>
            <Button size="lg" className="flex-1" onClick={add} disabled={pending}>
              {pending ? 'Agregando…' : 'Agregar al carrito'}
            </Button>
            <WishlistButton key={variant.id} variantId={variant.id} />
          </div>
        ) : variant !== null ? (
          <WishlistButton key={variant.id} variantId={variant.id} />
        ) : null}

        {variant !== null && !variant.purchasable && (
          <ProductAlertForm key={variant.id} kind="back-in-stock" variantId={variant.id} />
        )}
        {variant?.purchasable === true && variant.price !== null && (
          <ProductAlertForm key={`p-${variant.id}`} kind="price-drop" variantId={variant.id} />
        )}

        <p className="text-sm text-muted-foreground">
          Calcula el costo y la fecha de envío en el{' '}
          <Link href="/carrito" className="underline">
            carrito
          </Link>
          .
        </p>
      </div>
    </div>
  );
}

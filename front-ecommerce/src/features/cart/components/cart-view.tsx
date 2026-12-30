'use client';

import { Bookmark, Minus, Plus, Tag, Trash2, X } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { type ReactNode, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { cn } from '@commerce/ui/lib/utils';
import { notifyCartChanged } from '@/features/layout/use-session';
import { type ActionResult } from '@/lib/action-result';
import { formatMoney } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { type CartLineDto, type CartResponseDto } from '@/generated/store/model';
import {
  applyCoupon,
  moveToCart,
  removeCoupon,
  removeLine,
  saveForLater,
  updateLineQuantity,
} from '../actions';
import { checkoutBlocker, isBlocking, issueMessage } from '../presentation';
import { ShippingSelector } from './shipping-selector';

export function CartView({ initial }: { readonly initial: CartResponseDto }) {
  const [cart, setCart] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [coupon, setCoupon] = useState('');

  function run(action: () => Promise<ActionResult<CartResponseDto>>, success?: string) {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setCart(result.data);
      notifyCartChanged();
      if (success) toast.success(success);
    });
  }

  if (cart.lines.length === 0 && cart.savedForLater.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-10 text-center">
        <p className="text-lg font-medium">Tu carrito está vacío</p>
        <Link
          href="/productos"
          className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
        >
          Ver productos
        </Link>
      </div>
    );
  }

  const blocker = checkoutBlocker(cart);
  const totals = cart.totals;
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]" aria-busy={pending}>
      <div className="space-y-8">
        {cart.promotionHints.length > 0 && (
          <ul className="space-y-2">
            {cart.promotionHints.map((hint) => (
              <li
                key={hint.promotionId}
                className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
              >
                {hint.message}
              </li>
            ))}
          </ul>
        )}
        <section aria-labelledby="productos-carrito">
          <h2 id="productos-carrito" className="sr-only">
            Productos
          </h2>
          {cart.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No tienes productos en el carrito. Mueve alguno de los guardados.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {cart.lines.map((line) => (
                <CartLine
                  key={line.id}
                  line={line}
                  disabled={pending}
                  onQuantity={(quantity) => run(() => updateLineQuantity(line.id, quantity))}
                  onRemove={() => run(() => removeLine(line.id), 'Producto quitado')}
                  onSave={() => run(() => saveForLater(line.id), 'Guardado para después')}
                />
              ))}
            </ul>
          )}
        </section>

        <ShippingSelector cart={cart} disabled={pending} onChange={run} />

        {cart.savedForLater.length > 0 && (
          <section aria-labelledby="guardados">
            <h2 id="guardados" className="mb-3 font-semibold">
              Guardados para después ({cart.savedForLater.length})
            </h2>
            <ul className="divide-y rounded-lg border">
              {cart.savedForLater.map((line) => (
                <li key={line.id} className="flex items-center gap-3 p-3 text-sm">
                  <LineImage line={line} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{line.title ?? line.sku}</p>
                    {line.unitPriceCents !== null && (
                      <p className="text-muted-foreground">{formatMoney(line.unitPriceCents)}</p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => run(() => moveToCart(line.id), 'Movido al carrito')}
                  >
                    Mover al carrito
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Quitar ${line.title ?? ''}`}
                    disabled={pending}
                    onClick={() => run(() => removeLine(line.id))}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        <section className="rounded-lg border p-4" aria-labelledby="cupones">
          <h2 id="cupones" className="mb-2 flex items-center gap-2 font-semibold">
            <Tag className="size-4" aria-hidden /> Cupón
          </h2>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              run(() => applyCoupon(coupon), 'Cupón agregado');
              setCoupon('');
            }}
          >
            <label htmlFor="cupon" className="sr-only">
              Código del cupón
            </label>
            <Input
              id="cupon"
              value={coupon}
              maxLength={64}
              autoCapitalize="characters"
              placeholder="Código"
              onChange={(event) => setCoupon(event.target.value)}
            />
            <Button type="submit" variant="outline" disabled={pending || coupon.trim() === ''}>
              Aplicar
            </Button>
          </form>
          {cart.coupons.length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {cart.coupons.map((item) => (
                <li key={item.code} className="flex items-start justify-between gap-2">
                  <span>
                    <span className="font-mono font-medium">{item.code}</span>
                    <span
                      className={cn(
                        'block text-xs',
                        item.status === 'applied' ? 'text-emerald-700' : 'text-muted-foreground',
                      )}
                    >
                      {item.status === 'applied' ? 'Aplicado' : (item.message ?? 'No aplica a este carrito')}
                    </span>
                  </span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Quitar el cupón ${item.code}`}
                    disabled={pending}
                    onClick={() => run(() => removeCoupon(item.code))}
                  >
                    <X className="size-4" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-2 rounded-lg border p-4 text-sm" aria-labelledby="resumen">
          <h2 id="resumen" className="mb-2 font-semibold">
            Resumen
          </h2>
          <Row label={`Productos (${totals.itemCount})`} value={formatMoney(totals.subtotalCents)} />
          {cart.promotions.map((promotion) => (
            <Row
              key={promotion.promotionId}
              label={
                <>
                  {promotion.couponCode ? `${promotion.name} (${promotion.couponCode})` : promotion.name}{' '}
                  <Link
                    href={`/promociones/${promotion.promotionId}`}
                    className="text-xs text-muted-foreground underline"
                  >
                    Condiciones
                  </Link>
                </>
              }
              value={`-${formatMoney(promotion.discountCents)}`}
              accent
            />
          ))}
          <Row
            label="Envío"
            value={
              totals.shippingCents === null
                ? 'Por calcular'
                : totals.shippingCents === 0
                  ? 'Gratis'
                  : formatMoney(totals.shippingCents)
            }
          />
          <div className="flex justify-between border-t pt-2 text-base font-semibold">
            <span>Total</span>
            <span>{formatMoney(totals.totalCents)}</span>
          </div>
          <p className="text-xs text-muted-foreground">Incluye IGV de {formatMoney(totals.igvCents)}.</p>
          {blocker !== null && <p className="rounded bg-muted p-2 text-xs">{blocker}</p>}
          {blocker === null ? (
            <Link
              href="/checkout"
              className="mt-2 flex h-11 items-center justify-center rounded-md bg-primary font-medium text-primary-foreground"
            >
              Continuar con la compra
            </Link>
          ) : (
            <Button className="mt-2 h-11 w-full" disabled>
              Continuar con la compra
            </Button>
          )}
        </section>
      </aside>
    </div>
  );
}

function Row({
  label,
  value,
  accent = false,
}: {
  readonly label: ReactNode;
  readonly value: string;
  readonly accent?: boolean;
}) {
  return (
    <div className={cn('flex justify-between gap-2', accent && 'text-emerald-700')}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function LineImage({ line }: { readonly line: CartLineDto }) {
  const src = mediaUrl(line.imageUrl);
  return (
    <span className="relative block size-16 shrink-0 overflow-hidden rounded-md bg-muted">
      {src !== null && <Image src={src} alt="" fill sizes="64px" className="object-cover" />}
    </span>
  );
}

function CartLine({
  line,
  disabled,
  onQuantity,
  onRemove,
  onSave,
}: {
  readonly line: CartLineDto;
  readonly disabled: boolean;
  readonly onQuantity: (quantity: number) => void;
  readonly onRemove: () => void;
  readonly onSave: () => void;
}) {
  const step = line.quantityRules?.step ?? 1;
  const name = line.title ?? line.sku ?? 'Producto';
  return (
    <li className="flex gap-3 p-3">
      <LineImage line={line} />
      <div className="min-w-0 flex-1 space-y-1 text-sm">
        <div className="flex justify-between gap-2">
          <div className="min-w-0">
            {line.slug ? (
              <Link
                href={`/productos/${line.slug}?variante=${line.variantId}`}
                className="font-medium hover:underline"
              >
                {name}
              </Link>
            ) : (
              <p className="font-medium">{name}</p>
            )}
            {line.options.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {line.options.map((option) => `${option.name}: ${option.value}`).join(' · ')}
              </p>
            )}
            {line.isGift && <p className="text-xs font-medium text-emerald-700">Regalo</p>}
          </div>
          <div className="text-right">
            {line.netTotalCents !== null && (
              <p className="font-semibold">{formatMoney(line.netTotalCents)}</p>
            )}
            {line.discountCents > 0 && line.lineTotalCents !== null && (
              <s className="text-xs text-muted-foreground">{formatMoney(line.lineTotalCents)}</s>
            )}
          </div>
        </div>
        {line.discounts.map((discount) => (
          <p key={discount.promotionId} className="text-xs text-emerald-700">
            {discount.name}: -{formatMoney(discount.amountCents)}
          </p>
        ))}
        {line.issues.map((issue) => (
          <p
            key={issue.code}
            className={cn('text-xs', isBlocking(issue) ? 'text-destructive' : 'text-amber-700')}
            role="alert"
          >
            {issueMessage(issue)}
          </p>
        ))}
        {!line.isGift && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <div
              className="flex items-center rounded-md border"
              role="group"
              aria-label={`Cantidad de ${name}`}
            >
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Quitar una unidad"
                disabled={disabled}
                onClick={() => onQuantity(Math.max(0, line.quantity - step))}
              >
                <Minus className="size-3.5" aria-hidden />
              </Button>
              <span className="w-8 text-center tabular-nums">{line.quantity}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Agregar una unidad"
                disabled={disabled}
                onClick={() => onQuantity(line.quantity + step)}
              >
                <Plus className="size-3.5" aria-hidden />
              </Button>
            </div>
            <Button variant="ghost" size="sm" disabled={disabled} onClick={onSave}>
              <Bookmark className="size-4" aria-hidden /> Guardar
            </Button>
            <Button variant="ghost" size="sm" disabled={disabled} onClick={onRemove}>
              <Trash2 className="size-4" aria-hidden /> Quitar
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

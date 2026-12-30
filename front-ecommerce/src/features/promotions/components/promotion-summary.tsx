import Link from 'next/link';
import { type StorePromotionDto } from '@/generated/store/model';
import {
  durationText,
  promotionConditions,
  promotionHref,
  STATUS_LABELS,
  stockText,
  termsHref,
} from '../promotions';

/** Tarjeta del listado: lo que exige el DL 1044 en cada anuncio (duración y stock mínimo). */
export function PromotionCard({ promotion }: { readonly promotion: StorePromotionDto }) {
  const stock = stockText(promotion);
  const terms = termsHref(promotion);
  return (
    <article className="flex h-full flex-col rounded-lg border p-4">
      <p className="text-xs font-medium tracking-wide text-emerald-700 uppercase">{promotion.benefit}</p>
      <h2 className="mt-1 text-lg font-semibold">
        <Link href={promotionHref(promotion.id)} className="hover:underline">
          {promotion.name}
        </Link>
      </h2>
      {promotion.description && <p className="mt-2 text-sm text-muted-foreground">{promotion.description}</p>}
      <dl className="mt-3 space-y-1 text-sm">
        <div>
          <dt className="sr-only">Vigencia</dt>
          <dd>{durationText(promotion)}</dd>
        </div>
        {stock && (
          <div>
            <dt className="sr-only">Stock</dt>
            <dd>{stock}</dd>
          </div>
        )}
      </dl>
      <p className="mt-auto flex flex-wrap gap-x-4 gap-y-1 pt-4 text-sm">
        <Link href={promotionHref(promotion.id)} className="underline">
          Ver condiciones
        </Link>
        {terms && (
          <Link href={terms} className="underline">
            Términos y condiciones
          </Link>
        )}
      </p>
    </article>
  );
}

/** Ficha completa de una promoción con sus condiciones y el enlace a sus T&C. */
export function PromotionDetail({ promotion }: { readonly promotion: StorePromotionDto }) {
  const stock = stockText(promotion);
  const terms = termsHref(promotion);
  return (
    <article className="mx-auto max-w-3xl">
      <p className="text-sm font-medium text-emerald-700">{promotion.benefit}</p>
      <h1 className="mt-1 text-2xl font-semibold">{promotion.name}</h1>
      {promotion.status !== 'active' && (
        <p role="note" className="mt-3 rounded-md border bg-muted p-3 text-sm">
          {STATUS_LABELS[promotion.status]}:{' '}
          {promotion.status === 'upcoming'
            ? 'esta promoción todavía no empieza.'
            : promotion.status === 'paused'
              ? 'la tienda suspendió esta promoción por ahora.'
              : 'esta promoción ya terminó. Sus condiciones se mantienen para las compras que la usaron.'}
        </p>
      )}
      {promotion.description && <p className="mt-4 leading-relaxed">{promotion.description}</p>}
      <dl className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border p-4">
          <dt className="text-sm font-medium">Vigencia</dt>
          <dd className="mt-1 text-sm">{durationText(promotion)}</dd>
        </div>
        <div className="rounded-lg border p-4">
          <dt className="text-sm font-medium">Stock</dt>
          <dd className="mt-1 text-sm">{stock ?? 'Sin límite de unidades para esta promoción.'}</dd>
        </div>
      </dl>
      <section aria-labelledby="condiciones" className="mt-6">
        <h2 id="condiciones" className="text-lg font-semibold">
          Condiciones
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
          {promotionConditions(promotion).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      <p className="mt-6 text-sm">
        {terms ? (
          <Link href={terms} className="font-medium underline">
            Leer los términos y condiciones ({promotion.terms!.title}, versión{' '}
            {promotion.terms!.versionNumber})
          </Link>
        ) : (
          'Los precios incluyen IGV. Aplican los términos y condiciones generales de la tienda.'
        )}
      </p>
      <p className="mt-6 text-sm">
        <Link href="/promociones" className="underline">
          Ver todas las promociones
        </Link>
      </p>
    </article>
  );
}

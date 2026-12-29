import type { Metadata } from 'next';
import Link from 'next/link';
import { productBySlug, productQuestions, productReviews } from '@/features/catalog/catalog';
import { Breadcrumbs } from '@/features/catalog/components/breadcrumbs';
import { ProductBuyBox } from '@/features/catalog/components/product-buy-box';
import { RatingStars } from '@/features/catalog/components/rating-stars';
import { breadcrumbJsonLd, jsonLdScript, productJsonLd } from '@/features/catalog/json-ld';
import { initialVariant, selectionOf } from '@/features/catalog/variants';
import { QuestionList } from '@/features/reviews/components/question-list';
import { AskQuestionForm } from '@/features/reviews/components/question-forms';
import { RatingSummary } from '@/features/reviews/components/rating-summary';
import { ReviewList } from '@/features/reviews/components/review-list';
import { absoluteUrl, mediaUrl } from '@/lib/media';
import { Markdown, plainText } from '@/lib/markdown';
import { type SearchParams, param } from '@/lib/search-params';
import { serverEnv } from '@/lib/server/env';

type Props = { readonly params: Promise<{ slug: string }>; readonly searchParams: Promise<SearchParams> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const product = await productBySlug((await params).slug);
  const image = mediaUrl(product.media[0]?.url);
  const description = product.seo.description ?? plainText(product.description ?? product.title);
  return {
    title: product.seo.title,
    description,
    alternates: { canonical: `/productos/${product.slug}` },
    openGraph: {
      title: product.seo.title,
      description,
      url: `/productos/${product.slug}`,
      ...(image === null
        ? {}
        : { images: [{ url: absoluteUrl(image, serverEnv().SITE_URL), alt: product.media[0]?.altText }] }),
    },
  };
}

export default async function ProductPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const query = await searchParams;
  const variantId = param(query, 'variante');
  const product = await productBySlug(
    slug,
    variantId === undefined ? '' : `?variante=${encodeURIComponent(variantId)}`,
  );
  const [reviews, questions] = await Promise.all([
    productReviews(product.slug, { pageSize: 5 }).catch(() => null),
    productQuestions(product.slug, { pageSize: 5 }).catch(() => null),
  ]);
  const siteUrl = serverEnv().SITE_URL;
  const trail = [
    ...product.breadcrumb.map((item) => ({ name: item.name, path: `/categorias/${item.slug}` })),
    { name: product.title, path: `/productos/${product.slug}` },
  ];

  const header = (
    <div className="space-y-1">
      {product.brand && <p className="text-sm text-muted-foreground uppercase">{product.brand.name}</p>}
      <h1 className="text-2xl font-semibold sm:text-3xl">{product.title}</h1>
      {product.subtitle && <p className="text-muted-foreground">{product.subtitle}</p>}
      {product.rating.count > 0 && product.rating.average !== null && (
        <a href="#resenas" className="inline-flex hover:underline">
          <RatingStars value={product.rating.average} count={product.rating.count} />
        </a>
      )}
    </div>
  );

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdScript(productJsonLd(product, siteUrl)) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdScript(breadcrumbJsonLd(trail, siteUrl)) }}
      />
      <Breadcrumbs
        items={[
          ...product.breadcrumb.map((item) => ({ name: item.name, href: `/categorias/${item.slug}` })),
          { name: product.title },
        ]}
      />
      <ProductBuyBox
        product={product}
        initialSelection={selectionOf(initialVariant(product, variantId))}
        header={header}
      />

      <div className="mt-12 grid gap-10 lg:grid-cols-[2fr_1fr]">
        <section aria-labelledby="descripcion">
          <h2 id="descripcion" className="mb-3 text-xl font-semibold">
            Descripción
          </h2>
          {product.description ? (
            <Markdown source={product.description} />
          ) : (
            <p className="text-muted-foreground">Sin descripción.</p>
          )}
        </section>
        <aside className="space-y-3 text-sm">
          {product.warranty && (
            <div className="rounded-lg border p-4">
              <h2 className="font-semibold">Garantía</h2>
              <p>
                {product.warranty.months} {product.warranty.months === 1 ? 'mes' : 'meses'}
              </p>
              {product.warranty.terms && (
                <p className="mt-1 text-muted-foreground">{product.warranty.terms}</p>
              )}
            </div>
          )}
          <div className="rounded-lg border p-4">
            <h2 className="font-semibold">Cambios y devoluciones</h2>
            <p className="text-muted-foreground">
              Puedes pedir la devolución desde tu cuenta dentro del plazo tras la entrega.{' '}
              <Link href="/legal/returns_policy" className="underline">
                Ver política
              </Link>
            </p>
          </div>
        </aside>
      </div>

      <section id="resenas" aria-labelledby="titulo-resenas" className="mt-12 scroll-mt-20">
        <h2 id="titulo-resenas" className="mb-4 text-xl font-semibold">
          Reseñas
        </h2>
        {reviews === null ? (
          <p className="text-sm text-muted-foreground">No pudimos cargar las reseñas.</p>
        ) : (
          <>
            <RatingSummary
              summary={reviews.summary}
              hrefForRating={(rating) => `/productos/${product.slug}/resenas?estrellas=${rating}`}
            />
            <ReviewList reviews={reviews.items} />
            {reviews.total > reviews.items.length && (
              <Link href={`/productos/${product.slug}/resenas`} className="text-sm font-medium underline">
                Ver las {reviews.total} reseñas
              </Link>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Solo pueden reseñar quienes compraron y recibieron el producto.{' '}
              <Link href={`/cuenta/resenas?producto=${product.id}`} className="underline">
                Escribir una reseña
              </Link>
            </p>
          </>
        )}
      </section>

      <section id="preguntas" aria-labelledby="titulo-preguntas" className="mt-12 scroll-mt-20">
        <h2 id="titulo-preguntas" className="mb-4 text-xl font-semibold">
          Preguntas y respuestas
        </h2>
        <AskQuestionForm slug={product.slug} />
        {questions !== null && (
          <>
            <QuestionList questions={questions.items} />
            {questions.total > questions.items.length && (
              <Link href={`/productos/${product.slug}/preguntas`} className="text-sm font-medium underline">
                Ver las {questions.total} preguntas
              </Link>
            )}
          </>
        )}
      </section>
    </>
  );
}

import { absoluteUrl, mediaUrl } from '@/lib/media';
import { plainText } from '@/lib/markdown';
import { type AvailabilityStatus, type ProductView } from './types';

const SCHEMA_AVAILABILITY: Readonly<Record<AvailabilityStatus, string>> = {
  in_stock: 'https://schema.org/InStock',
  low_stock: 'https://schema.org/LimitedAvailability',
  backorder: 'https://schema.org/BackOrder',
  preorder: 'https://schema.org/PreOrder',
  out_of_stock: 'https://schema.org/OutOfStock',
};

const amount = (cents: number) => (cents / 100).toFixed(2);

/** JSON-LD `Product` con una oferta por variante con precio (Google lo pide para los feeds). */
export function productJsonLd(product: ProductView, siteUrl: string) {
  const url = absoluteUrl(`/productos/${product.slug}`, siteUrl);
  const images = product.media
    .map((media) => mediaUrl(media.url))
    .filter((image): image is string => image !== null)
    .map((image) => absoluteUrl(image, siteUrl));
  const offers = product.variants
    .filter((variant) => variant.price !== null)
    .map((variant) => ({
      '@type': 'Offer',
      sku: variant.sku,
      url: product.variants.length > 1 ? `${url}?variante=${variant.id}` : url,
      price: amount(variant.price?.priceCents ?? 0),
      priceCurrency: variant.price?.currency ?? 'PEN',
      availability: SCHEMA_AVAILABILITY[variant.availability.status],
      itemCondition: 'https://schema.org/NewCondition',
    }));
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    description: plainText(product.description ?? product.seo.description ?? product.title, 5000),
    url,
    ...(images.length > 0 ? { image: images } : {}),
    ...(product.variants.length === 1 ? { sku: product.variants[0]?.sku } : {}),
    ...(product.brand === null ? {} : { brand: { '@type': 'Brand', name: product.brand.name } }),
    ...(offers.length > 0 ? { offers } : {}),
    ...(product.rating.count > 0 && product.rating.average !== null
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: product.rating.average.toFixed(1),
            reviewCount: product.rating.count,
            bestRating: 5,
            worstRating: 1,
          },
        }
      : {}),
  };
}

export function breadcrumbJsonLd(
  items: readonly { readonly name: string; readonly path: string }[],
  siteUrl: string,
) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: absoluteUrl(item.path, siteUrl),
    })),
  };
}

/** `<script type="application/ld+json">` sin permitir que el texto cierre la etiqueta. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

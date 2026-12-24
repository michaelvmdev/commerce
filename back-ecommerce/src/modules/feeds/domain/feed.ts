import { type StockProjection, variantAvailability } from '../../catalog/domain/store-search';

/**
 * Feeds de productos para publicidad (doc 17 §3.14): Google Merchant Center y el catálogo de Meta.
 * Un ítem por variante a la venta (con precio vigente e imagen); las variantes de un producto se
 * agrupan con `item_group_id`. Todo es puro: la persistencia trae las fichas publicadas.
 */

export const FEED_LIMITS = {
  title: 150,
  description: 5_000,
  additionalImages: 10,
  productType: 750,
} as const;

export interface FeedVariant {
  readonly id: string;
  readonly sku: string;
  readonly barcode: string | null;
  /** Detalle de la variante («Rojo / M»), si lo hay. */
  readonly title: string | null;
  readonly options: readonly { readonly name: string; readonly value: string }[];
  readonly priceCents: number | null;
  readonly compareAtPriceCents: number | null;
  readonly sellable: boolean;
  readonly stock: StockProjection | null;
}

export interface FeedImage {
  readonly url: string;
  readonly variantId: string | null;
}

export interface FeedProduct {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly description: string | null;
  readonly slug: string;
  readonly brand: string | null;
  /** Migas de la categoría principal, de la raíz a la hoja. */
  readonly categoryPath: readonly string[];
  readonly images: readonly FeedImage[];
  readonly variants: readonly FeedVariant[];
}

export type FeedAvailability = 'in_stock' | 'out_of_stock' | 'preorder' | 'backorder';

export interface FeedItem {
  readonly id: string;
  readonly itemGroupId: string | null;
  readonly title: string;
  readonly description: string;
  readonly link: string;
  readonly imageLink: string;
  readonly additionalImageLinks: readonly string[];
  readonly availability: FeedAvailability;
  /** Precio regular (el tachado si hay oferta). */
  readonly priceCents: number;
  readonly salePriceCents: number | null;
  readonly brand: string | null;
  readonly gtin: string | null;
  readonly mpn: string;
  readonly identifierExists: boolean;
  readonly condition: 'new';
  readonly productType: string | null;
  readonly color: string | null;
  readonly size: string | null;
}

export interface FeedContext {
  readonly storefrontUrl: string;
  /** Base para las URL relativas de imágenes (`/api/v1/files/…`). */
  readonly assetBaseUrl: string;
}

export interface FeedBuild {
  readonly items: FeedItem[];
  /** Variantes a la venta que no entran y por qué. */
  readonly skipped: { readonly sku: string; readonly reason: FeedSkipReason }[];
}

export type FeedSkipReason = 'no_price' | 'no_image' | 'not_sellable';

const COLOR_OPTION = /^(colou?r|tono)$/i;
const SIZE_OPTION = /^(talla|size|tamaño|tamano|medida)$/i;

export function buildFeed(products: readonly FeedProduct[], context: FeedContext): FeedBuild {
  const items: FeedItem[] = [];
  const skipped: { sku: string; reason: FeedSkipReason }[] = [];
  const storefront = trimSlash(context.storefrontUrl);
  for (const product of products) {
    const grouped = product.variants.length > 1;
    const productImages = product.images.map((image) => ({
      ...image,
      url: absoluteUrl(image.url, context.assetBaseUrl),
    }));
    const description = clip(
      plainText(product.description ?? '') || product.subtitle || product.title,
      FEED_LIMITS.description,
    );
    const productType =
      product.categoryPath.length === 0
        ? null
        : clip(product.categoryPath.join(' > '), FEED_LIMITS.productType);
    for (const variant of product.variants) {
      if (!variant.sellable) {
        skipped.push({ sku: variant.sku, reason: 'not_sellable' });
        continue;
      }
      if (variant.priceCents === null) {
        skipped.push({ sku: variant.sku, reason: 'no_price' });
        continue;
      }
      const images = [
        ...productImages.filter((image) => image.variantId === variant.id),
        ...productImages.filter((image) => image.variantId === null),
      ].map((image) => image.url);
      const unique = [...new Set(images)];
      if (unique.length === 0) {
        skipped.push({ sku: variant.sku, reason: 'no_image' });
        continue;
      }
      const onSale = variant.compareAtPriceCents !== null && variant.compareAtPriceCents > variant.priceCents;
      const gtin = variant.barcode !== null && isValidGtin(variant.barcode) ? variant.barcode.trim() : null;
      const details = variant.title ?? variant.options.map((option) => option.value).join(' / ');
      items.push({
        id: variant.sku,
        itemGroupId: grouped ? product.id : null,
        title: clip(
          grouped && details !== '' ? `${product.title} - ${details}` : product.title,
          FEED_LIMITS.title,
        ),
        description,
        link: `${storefront}/productos/${product.slug}${grouped ? `?variante=${variant.id}` : ''}`,
        imageLink: unique[0]!,
        additionalImageLinks: unique.slice(1, 1 + FEED_LIMITS.additionalImages),
        availability: feedAvailability(variant.stock),
        priceCents: onSale ? variant.compareAtPriceCents! : variant.priceCents,
        salePriceCents: onSale ? variant.priceCents : null,
        brand: product.brand,
        gtin,
        mpn: variant.sku,
        identifierExists: gtin !== null,
        condition: 'new',
        productType,
        color: optionValue(variant, COLOR_OPTION),
        size: optionValue(variant, SIZE_OPTION),
      });
    }
  }
  return { items, skipped };
}

export function feedAvailability(stock: StockProjection | null): FeedAvailability {
  const status = variantAvailability(stock).status;
  switch (status) {
    case 'in_stock':
    case 'low_stock':
      return 'in_stock';
    case 'out_of_stock':
      return 'out_of_stock';
    default:
      return status;
  }
}

/** GTIN-8, 12 (UPC), 13 (EAN) o 14 con su dígito verificador. */
export function isValidGtin(raw: string): boolean {
  const code = raw.trim();
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  if (/^0+$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((acc, digit, index) => acc + digit * (index % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Texto plano desde Markdown simple: sin marcas, enlaces ni etiquetas, espacios normalizados. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function absoluteUrl(url: string, base: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  return `${trimSlash(base)}${url.startsWith('/') ? '' : '/'}${url}`;
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function optionValue(variant: FeedVariant, pattern: RegExp): string | null {
  return variant.options.find((option) => pattern.test(option.name.trim()))?.value ?? null;
}

// ─── Formatos ─────────────────────────────────────────────────────────────────

export interface FeedChannel {
  readonly title: string;
  readonly link: string;
  readonly description: string;
}

/** «159.90 PEN», como lo piden Google y Meta. */
export function feedPrice(cents: number): string {
  return `${(cents / 100).toFixed(2)} PEN`;
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/** Caracteres de control que XML 1.0 no admite (todos salvo tabulador y saltos de línea). */
// eslint-disable-next-line no-control-regex
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

export function escapeXml(text: string): string {
  return text.replace(XML_INVALID, '').replace(/[&<>"']/g, (c) => XML_ESCAPES[c]!);
}

/** RSS 2.0 con el espacio `g:` de Google Merchant Center (también lo acepta Meta). */
export function renderGoogleRss(items: readonly FeedItem[], channel: FeedChannel): string {
  const tag = (name: string, value: string | null) =>
    value === null || value === '' ? '' : `      <${name}>${escapeXml(value)}</${name}>\n`;
  const body = items
    .map(
      (item) =>
        '    <item>\n' +
        tag('g:id', item.id) +
        tag('g:item_group_id', item.itemGroupId) +
        tag('g:title', item.title) +
        tag('g:description', item.description) +
        tag('g:link', item.link) +
        tag('g:image_link', item.imageLink) +
        item.additionalImageLinks.map((link) => tag('g:additional_image_link', link)).join('') +
        tag('g:availability', item.availability) +
        tag('g:price', feedPrice(item.priceCents)) +
        tag('g:sale_price', item.salePriceCents === null ? null : feedPrice(item.salePriceCents)) +
        tag('g:brand', item.brand) +
        tag('g:gtin', item.gtin) +
        tag('g:mpn', item.mpn) +
        tag('g:identifier_exists', item.identifierExists ? 'yes' : 'no') +
        tag('g:condition', item.condition) +
        tag('g:product_type', item.productType) +
        tag('g:color', item.color) +
        tag('g:size', item.size) +
        '    </item>\n',
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n' +
    '  <channel>\n' +
    `    <title>${escapeXml(channel.title)}</title>\n` +
    `    <link>${escapeXml(channel.link)}</link>\n` +
    `    <description>${escapeXml(channel.description)}</description>\n` +
    body +
    '  </channel>\n' +
    '</rss>\n'
  );
}

export const META_COLUMNS = [
  'id',
  'item_group_id',
  'title',
  'description',
  'availability',
  'condition',
  'price',
  'sale_price',
  'link',
  'image_link',
  'additional_image_link',
  'brand',
  'gtin',
  'mpn',
  'product_type',
  'color',
  'size',
] as const;

const META_AVAILABILITY: Record<FeedAvailability, string> = {
  in_stock: 'in stock',
  out_of_stock: 'out of stock',
  preorder: 'preorder',
  backorder: 'available for order',
};

/** CSV (RFC 4180) con las columnas del catálogo de Meta. */
export function renderMetaCsv(items: readonly FeedItem[]): string {
  const cell = (value: string | null) => {
    const text = value ?? '';
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows = items.map((item) =>
    [
      item.id,
      item.itemGroupId,
      item.title,
      item.description,
      META_AVAILABILITY[item.availability],
      item.condition,
      feedPrice(item.priceCents),
      item.salePriceCents === null ? null : feedPrice(item.salePriceCents),
      item.link,
      item.imageLink,
      item.additionalImageLinks.join(','),
      item.brand,
      item.gtin,
      item.mpn,
      item.productType,
      item.color,
      item.size,
    ]
      .map(cell)
      .join(','),
  );
  return [META_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}

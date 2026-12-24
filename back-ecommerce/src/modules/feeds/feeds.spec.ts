import { GetProductFeedHandler, GetProductFeedQuery, type FeedCatalog } from './application/feed-queries';
import {
  absoluteUrl,
  buildFeed,
  escapeXml,
  feedAvailability,
  feedPrice,
  type FeedProduct,
  type FeedVariant,
  isValidGtin,
  META_COLUMNS,
  plainText,
  renderGoogleRss,
  renderMetaCsv,
} from './domain/feed';

const context = { storefrontUrl: 'https://tienda.pe/', assetBaseUrl: 'https://tienda.pe' };

const variant = (over: Partial<FeedVariant> = {}): FeedVariant => ({
  id: 'v-1',
  sku: 'POLO-ROJ-M',
  barcode: null,
  title: null,
  options: [],
  priceCents: 4990,
  compareAtPriceCents: null,
  sellable: true,
  stock: null,
  ...over,
});

const product = (over: Partial<FeedProduct> = {}): FeedProduct => ({
  id: 'p-1',
  title: 'Polo básico',
  subtitle: 'Algodón pima',
  description: '## Polo\n\n**Suave** y [fresco](https://x.pe). <b>Peruano</b>',
  slug: 'polo-basico',
  brand: 'Andina',
  categoryPath: ['Ropa', 'Polos'],
  images: [{ url: '/api/v1/files/f-1', variantId: null }],
  variants: [variant()],
  ...over,
});

describe('feed de productos', () => {
  it('un producto simple: un ítem sin grupo, con texto plano e imagen absoluta', () => {
    const { items, skipped } = buildFeed([product()], context);
    expect(skipped).toEqual([]);
    expect(items).toEqual([
      {
        id: 'POLO-ROJ-M',
        itemGroupId: null,
        title: 'Polo básico',
        description: 'Polo Suave y fresco. Peruano',
        link: 'https://tienda.pe/productos/polo-basico',
        imageLink: 'https://tienda.pe/api/v1/files/f-1',
        additionalImageLinks: [],
        availability: 'in_stock',
        priceCents: 4990,
        salePriceCents: null,
        brand: 'Andina',
        gtin: null,
        mpn: 'POLO-ROJ-M',
        identifierExists: false,
        condition: 'new',
        productType: 'Ropa > Polos',
        color: null,
        size: null,
      },
    ]);
  });

  it('variantes agrupadas con su imagen primero, opciones, oferta y GTIN válido', () => {
    const { items, skipped } = buildFeed(
      [
        product({
          description: null,
          categoryPath: [],
          images: [
            { url: 'https://cdn.pe/a.jpg', variantId: null },
            { url: 'https://cdn.pe/azul.jpg', variantId: 'v-2' },
            { url: 'https://cdn.pe/a.jpg', variantId: null },
          ],
          variants: [
            variant({
              options: [
                { name: 'Color', value: 'Rojo' },
                { name: 'Talla', value: 'M' },
              ],
              barcode: '7750885012345',
              compareAtPriceCents: 5990,
              stock: { availableQuantity: 0, status: 'preorder', allowBackorder: true },
            }),
            variant({
              id: 'v-2',
              sku: 'POLO-AZU-M',
              title: 'Azul / M',
              barcode: '4006381333931',
              stock: { availableQuantity: 2, status: 'low_stock', allowBackorder: false },
            }),
            variant({ id: 'v-3', sku: 'POLO-X', priceCents: null }),
            variant({ id: 'v-4', sku: 'POLO-Y', sellable: false }),
          ],
        }),
        product({ id: 'p-2', images: [], variants: [variant({ sku: 'SIN-FOTO' })] }),
      ],
      context,
    );
    expect(skipped).toEqual([
      { sku: 'POLO-X', reason: 'no_price' },
      { sku: 'POLO-Y', reason: 'not_sellable' },
      { sku: 'SIN-FOTO', reason: 'no_image' },
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      itemGroupId: 'p-1',
      title: 'Polo básico - Rojo / M',
      description: 'Algodón pima',
      link: 'https://tienda.pe/productos/polo-basico?variante=v-1',
      availability: 'preorder',
      priceCents: 5990,
      salePriceCents: 4990,
      gtin: null,
      identifierExists: false,
      productType: null,
      color: 'Rojo',
      size: 'M',
      imageLink: 'https://cdn.pe/a.jpg',
      additionalImageLinks: [],
    });
    expect(items[1]).toMatchObject({
      title: 'Polo básico - Azul / M',
      availability: 'in_stock',
      gtin: '4006381333931',
      identifierExists: true,
      imageLink: 'https://cdn.pe/azul.jpg',
      additionalImageLinks: ['https://cdn.pe/a.jpg'],
    });
  });

  it('recorta título y descripción largos y usa el título si no hay más texto', () => {
    const { items } = buildFeed(
      [product({ title: 'x'.repeat(200), subtitle: null, description: '   ' })],
      context,
    );
    expect(items[0]!.title).toHaveLength(150);
    expect(items[0]!.title.endsWith('…')).toBe(true);
    expect(items[0]!.description).toHaveLength(200);
    const long = buildFeed([product({ description: 'palabra '.repeat(1000) })], context);
    expect(long.items[0]!.description).toHaveLength(5000);
  });

  it('disponibilidad, GTIN, precio, URL y texto', () => {
    expect(feedAvailability(null)).toBe('in_stock');
    expect(feedAvailability({ availableQuantity: 0, status: 'out_of_stock', allowBackorder: false })).toBe(
      'out_of_stock',
    );
    expect(feedAvailability({ availableQuantity: 0, status: 'in_stock', allowBackorder: true })).toBe(
      'backorder',
    );
    expect(isValidGtin('4006381333931')).toBe(true);
    expect(isValidGtin('036000291452')).toBe(true);
    expect(isValidGtin('96385074')).toBe(true);
    expect(isValidGtin('4006381333932')).toBe(false);
    expect(isValidGtin('00000000')).toBe(false);
    expect(isValidGtin('12345')).toBe(false);
    expect(feedPrice(15990)).toBe('159.90 PEN');
    expect(absoluteUrl('img/a.jpg', 'https://t.pe/')).toBe('https://t.pe/img/a.jpg');
    expect(absoluteUrl('HTTPS://cdn.pe/a.jpg', 'https://t.pe')).toBe('HTTPS://cdn.pe/a.jpg');
    expect(plainText('- uno\n1. dos\n> tres ![foto](x.png) `cod` ~~no~~')).toBe('uno dos tres cod no');
    expect(escapeXml('a & <b> "c" \'d\'\u0001')).toBe('a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos;');
  });

  it('XML de Google con atributos g: y escapado', () => {
    const { items } = buildFeed(
      [
        product({
          brand: 'A & B',
          variants: [variant({ barcode: '4006381333931', compareAtPriceCents: 5990 })],
        }),
      ],
      context,
    );
    const xml = renderGoogleRss(items, {
      title: 'Mi Tienda',
      link: 'https://tienda.pe',
      description: 'Catálogo',
    });
    expect(xml).toContain('<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">');
    expect(xml).toContain('<g:brand>A &amp; B</g:brand>');
    expect(xml).toContain('<g:price>59.90 PEN</g:price>');
    expect(xml).toContain('<g:sale_price>49.90 PEN</g:sale_price>');
    expect(xml).toContain('<g:identifier_exists>yes</g:identifier_exists>');
    expect(xml).not.toContain('g:item_group_id');
    expect(renderGoogleRss([], { title: 'T', link: 'https://t.pe', description: 'D' })).not.toContain(
      '<item>',
    );
  });

  it('CSV de Meta con comillas y disponibilidad en palabras', () => {
    const { items } = buildFeed(
      [
        product({
          title: 'Polo "pima", rojo',
          images: [
            { url: 'https://cdn.pe/a.jpg', variantId: null },
            { url: 'https://cdn.pe/b.jpg', variantId: null },
          ],
          variants: [variant({ stock: { availableQuantity: 0, status: 'in_stock', allowBackorder: true } })],
        }),
      ],
      context,
    );
    const csv = renderMetaCsv(items).split('\r\n');
    expect(csv[0]).toBe(META_COLUMNS.join(','));
    expect(csv[1]).toContain('"Polo ""pima"", rojo"');
    expect(csv[1]).toContain(',available for order,new,49.90 PEN,,');
    expect(csv[1]).toContain('https://cdn.pe/b.jpg');
    expect(csv[2]).toBe('');
  });
});

describe('GetProductFeedHandler', () => {
  const catalog = (name: string | null): FeedCatalog => ({
    publishedProducts: async () => [product()],
    storeName: async () => name,
  });
  const clock = { now: () => new Date('2027-01-10T15:00:00Z') };

  it('Google con el nombre de la tienda y Meta en CSV', async () => {
    const google = await new GetProductFeedHandler(catalog('Mi Tienda'), context, clock).execute(
      new GetProductFeedQuery('google'),
    );
    expect(google).toMatchObject({
      format: 'google',
      contentType: 'application/xml; charset=utf-8',
      items: 1,
    });
    expect(google.body).toContain('<title>Mi Tienda</title>');
    const fallback = await new GetProductFeedHandler(catalog(null), context, clock).execute(
      new GetProductFeedQuery('google'),
    );
    expect(fallback.body).toContain('<title>Tienda</title>');
    const meta = await new GetProductFeedHandler(catalog(null), context, clock).execute(
      new GetProductFeedQuery('meta'),
    );
    expect(meta).toMatchObject({
      format: 'meta',
      contentType: 'text/csv; charset=utf-8',
      items: 1,
      skipped: 0,
    });
  });
});

import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type CatalogReadModel,
  type CategoryRef,
  type CategoryView,
  type ListingSearch,
  type ListingSummaryView,
  type ListingView,
  type Page,
  type PriceRangeView,
  type PriceView,
  type StoreProductLookup,
  type StoreRatingDetailView,
  type StoreRatingView,
  type StoreSearch,
  type StoreSearchResult,
} from '../../application/queries';
import {
  type AvailabilityStatus,
  productAvailability,
  type StockProjection,
  type StoreSort,
  variantAvailability,
} from '../../domain/store-search';
import { DEFAULT_PRICE_LIST, isCurrentPrice, PRODUCT_REDIRECT } from './catalog-persistence';

const SEO_DESCRIPTION_FALLBACK = 160;

const VARIANTS_WITH_PRICES = {
  orderBy: { position: 'asc' },
  include: {
    prices: { where: { priceListCode: DEFAULT_PRICE_LIST } },
    availability: true,
    optionValues: { include: { optionValue: { include: { option: true } } } },
  },
} as const satisfies Prisma.Product$variantsArgs;

type VariantRow = Prisma.VariantGetPayload<{ include: (typeof VARIANTS_WITH_PRICES)['include'] }>;
type CategoryRow = Prisma.CategoryGetPayload<object>;

/** Consultas de lectura del catálogo (CQRS): SQL directo vía Prisma, sin reconstruir agregados. */
@Injectable()
export class PrismaCatalogReadModel implements CatalogReadModel {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Backoffice ────────────────────────────────────────────────────────────

  async searchListings(criteria: ListingSearch): Promise<Page<ListingSummaryView>> {
    const text = criteria.text?.trim();
    const where: Prisma.ProductWhereInput = {
      ...(criteria.publicationStatus ? { publicationStatus: criteria.publicationStatus } : {}),
      ...(text
        ? {
            OR: [
              { title: { contains: text, mode: 'insensitive' } },
              { variants: { some: { sku: { contains: text, mode: 'insensitive' } } } },
            ],
          }
        : {}),
      ...(criteria.categoryId
        ? {
            AND: [
              {
                OR: [
                  { primaryCategoryId: criteria.categoryId },
                  { categories: { some: { categoryId: criteria.categoryId } } },
                ],
              },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
        include: {
          media: { orderBy: { position: 'asc' }, take: 1 },
          _count: { select: { variants: true } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        slug: row.slug,
        publicationStatus: row.publicationStatus,
        erpStatus: row.erpStatus,
        mainImageUrl: row.media[0]?.url ?? null,
        variantCount: row._count.variants,
        updatedAt: row.updatedAt,
        version: row.version,
      })),
      page: criteria.page,
      pageSize: criteria.pageSize,
      total,
    };
  }

  async listing(id: string, now: Date): Promise<ListingView | null> {
    const row = await this.prisma.product.findUnique({
      where: { id },
      include: {
        brand: true,
        primaryCategory: true,
        categories: { orderBy: { sortOrder: 'asc' }, include: { category: true } },
        variants: VARIANTS_WITH_PRICES,
        media: { orderBy: { position: 'asc' } },
      },
    });
    if (row === null) return null;
    return {
      id: row.id,
      title: row.title,
      slug: row.slug,
      subtitle: row.subtitle,
      description: row.description,
      brand: row.brand && { id: row.brand.id, name: row.brand.name },
      primaryCategory: row.primaryCategory && categoryRef(row.primaryCategory),
      secondaryCategories: row.categories.map(({ category }) => categoryRef(category)),
      tags: row.tags,
      seoTitle: row.seoTitle,
      seoDescription: row.seoDescription,
      warrantyMonths: row.warrantyMonths,
      warrantyTerms: row.warrantyTerms,
      publicationStatus: row.publicationStatus,
      publishedAt: row.publishedAt,
      erpStatus: row.erpStatus,
      isSellable: row.isSellable,
      variants: row.variants.map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        title: variant.title,
        optionValues: optionValues(variant),
        erpStatus: variant.erpStatus,
        isSellable: variant.isSellable,
        price: currentPrice(variant, now),
      })),
      media: row.media.map(mediaView),
      updatedAt: row.updatedAt,
      version: row.version,
    };
  }

  async categories(onlyPublished: boolean): Promise<CategoryView[]> {
    const rows = await this.prisma.category.findMany({
      orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
    const visible = onlyPublished ? visibleCategories(rows) : rows;
    return visible.map((row) => ({
      id: row.id,
      parentId: row.parentId,
      name: row.name,
      slug: row.slug,
      path: row.path,
      depth: row.depth,
      sortOrder: row.sortOrder,
      description: row.description,
      seoTitle: row.seoTitle,
      seoDescription: row.seoDescription,
      status: row.status === 'published' ? 'published' : 'hidden',
    }));
  }

  brands(): Promise<{ id: string; name: string; slug: string }[]> {
    return this.prisma.brand.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true },
    });
  }

  // ─── Tienda ────────────────────────────────────────────────────────────────

  async storeSearch(criteria: StoreSearch, now: Date): Promise<StoreSearchResult | null> {
    let categoryIds: string[] | null = null;
    if (criteria.categorySlug !== undefined) {
      const visible = visibleCategories(await this.prisma.category.findMany());
      const root = visible.find((category) => category.slug === criteria.categorySlug);
      if (root === undefined) return null;
      categoryIds = visible
        .filter((category) => category.path === root.path || category.path.startsWith(`${root.path}/`))
        .map((category) => category.id);
    }
    const sql = storeSearchSql(criteria, categoryIds, now);
    const [ranked, [facets]] = await this.prisma.$transaction([
      this.prisma.$queryRaw<{ id: string }[]>(sql.page),
      this.prisma.$queryRaw<FacetsRow[]>(sql.facets),
    ]);
    const ids = ranked.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await this.prisma.product.findMany({
            where: { id: { in: ids } },
            include: {
              brand: true,
              media: { where: { variantId: null }, orderBy: { position: 'asc' }, take: 1 },
              variants: {
                include: { prices: { where: { priceListCode: DEFAULT_PRICE_LIST } }, availability: true },
              },
            },
          });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = ids.flatMap((id) => {
      const row = byId.get(id);
      if (row === undefined) return [];
      const onSale = row.variants.filter(isOnSale).flatMap((variant) => {
        const price = currentPrice(variant, now);
        return price === null ? [] : [{ price, availability: variantAvailability(stockOf(variant)) }];
      });
      return [
        {
          id: row.id,
          title: row.title,
          slug: row.slug,
          subtitle: row.subtitle,
          brand: row.brand?.name ?? null,
          image: row.media[0] ? { url: row.media[0].url, altText: row.media[0].altText } : null,
          price: priceRange(onSale.map((offer) => offer.price)),
          availability: productAvailability(onSale.map((offer) => offer.availability)),
          rating: ratingOf(row),
        },
      ];
    });
    const row = facets ?? EMPTY_FACETS;
    return {
      items,
      page: criteria.page,
      pageSize: criteria.pageSize,
      total: Number(row.total),
      sort: criteria.sort,
      facets: {
        brands: (row.brands ?? []).map((brand) => ({
          slug: brand.slug,
          name: brand.name,
          count: Number(brand.count),
        })),
        price:
          row.price_min === null || row.price_max === null
            ? null
            : { minCents: Number(row.price_min), maxCents: Number(row.price_max) },
        inStockCount: Number(row.in_stock),
        onSaleCount: Number(row.on_sale),
      },
    };
  }

  async storeProduct(slug: string, now: Date): Promise<StoreProductLookup | null> {
    const row = await this.prisma.product.findFirst({
      where: { slug, publicationStatus: 'published' },
      include: {
        brand: true,
        primaryCategory: true,
        options: { orderBy: { position: 'asc' }, include: { values: { orderBy: { position: 'asc' } } } },
        variants: VARIANTS_WITH_PRICES,
        media: { orderBy: { position: 'asc' } },
      },
    });
    if (row === null) return this.redirect(slug);

    // Variantes visibles: activas en el ERP. A la venta: además vendibles y con precio vigente.
    // Comprables: a la venta y con stock (o pedidos sin stock permitidos).
    const offers = row.variants
      .filter((variant) => variant.erpStatus === 'active')
      .map((variant) => {
        const price = currentPrice(variant, now);
        const availability = variantAvailability(stockOf(variant));
        const onSale = variant.isSellable && price !== null;
        return {
          onSale,
          orderable: availability.orderable,
          view: {
            id: variant.id,
            sku: variant.sku,
            title: variant.title,
            optionValues: optionValues(variant),
            price,
            availability: { status: availability.status, remaining: availability.remaining },
            purchasable: onSale && availability.orderable,
          },
        };
      });
    const variants = offers.map((offer) => offer.view);
    const forSale = offers.filter((offer) => offer.onSale);
    const visibleIds = new Set(variants.map((variant) => variant.id));
    const usedValues = new Set(
      variants.flatMap((variant) => Object.entries(variant.optionValues).map(([o, v]) => `${o}=${v}`)),
    );
    const breadcrumb = row.primaryCategory === null ? [] : await this.breadcrumb(row.primaryCategory.path);

    return {
      kind: 'found',
      product: {
        id: row.id,
        title: row.title,
        slug: row.slug,
        subtitle: row.subtitle,
        description: row.description,
        brand: row.brand && { name: row.brand.name, slug: row.brand.slug },
        breadcrumb,
        tags: row.tags,
        seo: {
          title: row.seoTitle ?? row.title,
          description: row.seoDescription ?? row.description?.slice(0, SEO_DESCRIPTION_FALLBACK) ?? null,
        },
        warranty:
          row.warrantyMonths === null ? null : { months: row.warrantyMonths, terms: row.warrantyTerms },
        options: row.options
          .map((option) => ({
            name: option.name,
            values: option.values
              .map((value) => value.value)
              .filter((value) => usedValues.has(`${option.name}=${value}`)),
          }))
          .filter((option) => option.values.length > 0),
        variants,
        media: row.media
          .filter((media) => media.variantId === null || visibleIds.has(media.variantId))
          .map(mediaView),
        price: priceRange(forSale.map((offer) => offer.view.price)),
        availability: productAvailability(
          forSale.map((offer) => ({
            ...offer.view.availability,
            orderable: offer.orderable,
          })),
        ),
        rating: ratingDetailOf(row),
      },
    };
  }

  /** Slug antiguo de una ficha publicada → su slug actual (301). */
  private async redirect(slug: string): Promise<StoreProductLookup | null> {
    const redirect = await this.prisma.slugRedirect.findUnique({
      where: { entityType_fromSlug: { entityType: PRODUCT_REDIRECT, fromSlug: slug } },
    });
    if (redirect === null) return null;
    const target = await this.prisma.product.findFirst({
      where: { id: redirect.toEntityId, publicationStatus: 'published' },
      select: { slug: true },
    });
    return target === null ? null : { kind: 'moved', slug: target.slug };
  }

  /** La ruta materializada está hecha de slugs: "ropa/hombre/polos". */
  private async breadcrumb(path: string): Promise<{ name: string; slug: string }[]> {
    const slugs = path.split('/');
    const rows = await this.prisma.category.findMany({
      where: { slug: { in: slugs } },
      orderBy: { depth: 'asc' },
      select: { name: true, slug: true },
    });
    return rows;
  }
}

// ─── Búsqueda de la tienda (SQL) ─────────────────────────────────────────────

/** Coincidencia aproximada con el título (errores de tipeo): `word_similarity` de pg_trgm. */
const TYPO_SIMILARITY = 0.5;

interface FacetsRow {
  total: bigint;
  brands: { slug: string; name: string; count: number }[] | null;
  price_min: bigint | null;
  price_max: bigint | null;
  in_stock: bigint;
  on_sale: bigint;
}

const EMPTY_FACETS: FacetsRow = {
  total: 0n,
  brands: [],
  price_min: null,
  price_max: null,
  in_stock: 0n,
  on_sale: 0n,
};

/** Los agotados siempre al final; después, el orden elegido; el id desempata. */
const ratingOf = (row: { ratingCount: number; ratingAverage: Prisma.Decimal | null }): StoreRatingView => ({
  count: row.ratingCount,
  average: row.ratingCount === 0 || row.ratingAverage === null ? null : Number(row.ratingAverage),
});

const STARS = ['1', '2', '3', '4', '5'] as const;

function ratingDetailOf(row: {
  ratingCount: number;
  ratingAverage: Prisma.Decimal | null;
  ratingHistogram: Prisma.JsonValue;
  fitSummary: Prisma.JsonValue;
}): StoreRatingDetailView {
  const stored = (row.ratingHistogram ?? {}) as Record<string, unknown>;
  const histogram = Object.fromEntries(STARS.map((star) => [star, Number(stored[star] ?? 0)])) as Record<
    (typeof STARS)[number],
    number
  >;
  return {
    ...ratingOf(row),
    histogram,
    fit: (row.fitSummary as StoreRatingDetailView['fit']) ?? null,
  };
}

const ORDER_BY: Record<StoreSort, Prisma.Sql> = {
  relevance: Prisma.sql`orderable DESC, rank DESC, published_at DESC NULLS LAST, id`,
  newest: Prisma.sql`orderable DESC, published_at DESC NULLS LAST, id`,
  price_asc: Prisma.sql`orderable DESC, min_price ASC NULLS LAST, id`,
  price_desc: Prisma.sql`orderable DESC, min_price DESC NULLS LAST, id`,
  name: Prisma.sql`orderable DESC, lower(title), id`,
  rating: Prisma.sql`orderable DESC, rating_bayesian DESC NULLS LAST, rating_count DESC, id`,
};

/**
 * Una CTE `base` con las fichas publicadas de la categoría y el texto, y por ficha: el precio
 * más bajo a la venta, si se puede pedir y si tiene precio tachado. La página filtra todo; cada
 * faceta, todo menos lo suyo. Se hidrata después con Prisma, en el orden que da el SQL.
 */
function storeSearchSql(criteria: StoreSearch, categoryIds: string[] | null, now: Date) {
  const document = Prisma.sql`public.catalog_search_document(p.title, p.subtitle, p.tags, p.description)`;
  const text = criteria.text;
  const query = text === null ? null : Prisma.sql`to_tsquery('pg_catalog.spanish', ${text.tsquery})`;
  const similarity =
    text === null
      ? null
      : Prisma.sql`word_similarity(public.catalog_unaccent(lower(${text.raw})), public.catalog_unaccent(lower(p.title)))`;
  const textFilter =
    text === null || query === null || similarity === null
      ? Prisma.empty
      : Prisma.sql`AND (
          ${document} @@ ${query}
          OR ${similarity} >= ${TYPO_SIMILARITY}
          OR to_tsvector('pg_catalog.spanish', public.catalog_unaccent(coalesce(b.name, ''))) @@ ${query}
          OR EXISTS (SELECT 1 FROM variants sv WHERE sv.product_id = p.id AND sv.erp_status = 'active'
                     AND lower(sv.sku) = lower(${text.raw}))
        )`;
  const rank =
    query === null || similarity === null
      ? Prisma.sql`0::float8`
      : Prisma.sql`(ts_rank(${document}, ${query}) + ${similarity} / 2)::float8`;
  const categoryFilter =
    categoryIds === null
      ? Prisma.empty
      : Prisma.sql`AND (p.primary_category_id = ANY(${categoryIds}::uuid[])
          OR EXISTS (SELECT 1 FROM product_categories pc
                     WHERE pc.product_id = p.id AND pc.category_id = ANY(${categoryIds}::uuid[])))`;

  const base = Prisma.sql`
    WITH offers AS (
      SELECT v.product_id,
             min(vp.price_cents) AS min_price,
             bool_or(a.variant_id IS NULL OR a.allow_backorder OR a.available_quantity > 0) AS orderable,
             bool_or(vp.compare_at_price_cents IS NOT NULL AND vp.compare_at_price_cents > vp.price_cents) AS on_sale
        FROM variants v
        JOIN variant_prices vp ON vp.variant_id = v.id AND vp.price_list_code = ${DEFAULT_PRICE_LIST}
             AND (vp.valid_from IS NULL OR vp.valid_from <= ${now})
             AND (vp.valid_to IS NULL OR vp.valid_to > ${now})
        LEFT JOIN variant_availability a ON a.variant_id = v.id
       WHERE v.erp_status = 'active' AND v.is_sellable
       GROUP BY v.product_id
    ),
    base AS (
      SELECT p.id, p.title, p.published_at, p.rating_bayesian, p.rating_count,
             p.brand_id, b.slug AS brand_slug, b.name AS brand_name,
             o.min_price, coalesce(o.orderable, false) AS orderable, coalesce(o.on_sale, false) AS on_sale,
             ${rank} AS rank
        FROM products p
        LEFT JOIN brands b ON b.id = p.brand_id
        LEFT JOIN offers o ON o.product_id = p.id
       WHERE p.publication_status = 'published' ${categoryFilter} ${textFilter}
    )`;

  const brand =
    criteria.brandSlugs.length === 0
      ? Prisma.sql`TRUE`
      : Prisma.sql`brand_slug = ANY(${[...criteria.brandSlugs]}::text[])`;
  const price = Prisma.sql`${
    criteria.minPriceCents === undefined
      ? Prisma.sql`TRUE`
      : Prisma.sql`min_price >= ${criteria.minPriceCents}`
  } AND ${
    criteria.maxPriceCents === undefined
      ? Prisma.sql`TRUE`
      : Prisma.sql`min_price <= ${criteria.maxPriceCents}`
  }`;
  const stock = criteria.inStock ? Prisma.sql`orderable` : Prisma.sql`TRUE`;
  const sale = criteria.onSale ? Prisma.sql`on_sale` : Prisma.sql`TRUE`;

  return {
    page: Prisma.sql`${base}
      SELECT id FROM base
       WHERE ${brand} AND ${price} AND ${stock} AND ${sale}
       ORDER BY ${ORDER_BY[criteria.sort]}
       LIMIT ${criteria.pageSize} OFFSET ${(criteria.page - 1) * criteria.pageSize}`,
    facets: Prisma.sql`${base}
      SELECT
        (SELECT count(*) FROM base WHERE ${brand} AND ${price} AND ${stock} AND ${sale}) AS total,
        (SELECT json_agg(json_build_object('slug', f.brand_slug, 'name', f.brand_name, 'count', f.n)
                         ORDER BY f.n DESC, f.brand_name)
           FROM (SELECT brand_slug, brand_name, count(*) AS n FROM base
                  WHERE brand_slug IS NOT NULL AND ${price} AND ${stock} AND ${sale}
                  GROUP BY brand_slug, brand_name) f) AS brands,
        (SELECT min(min_price) FROM base WHERE ${brand} AND ${stock} AND ${sale}) AS price_min,
        (SELECT max(min_price) FROM base WHERE ${brand} AND ${stock} AND ${sale}) AS price_max,
        (SELECT count(*) FROM base WHERE ${brand} AND ${price} AND orderable AND ${sale}) AS in_stock,
        (SELECT count(*) FROM base WHERE ${brand} AND ${price} AND ${stock} AND on_sale) AS on_sale`,
  };
}

function stockOf(variant: {
  availability: { availableQuantity: number; status: AvailabilityStatus; allowBackorder: boolean } | null;
}): StockProjection | null {
  return variant.availability === null
    ? null
    : {
        availableQuantity: variant.availability.availableQuantity,
        status: variant.availability.status,
        allowBackorder: variant.availability.allowBackorder,
      };
}

function categoryRef(row: CategoryRow): CategoryRef {
  return { id: row.id, name: row.name, slug: row.slug, path: row.path };
}

/** Publicadas y sin un ancestro oculto. */
function visibleCategories(rows: CategoryRow[]): CategoryRow[] {
  const hiddenPaths = rows.filter((row) => row.status !== 'published').map((row) => row.path);
  return rows.filter(
    (row) => !hiddenPaths.some((hidden) => row.path === hidden || row.path.startsWith(`${hidden}/`)),
  );
}

function optionValues(variant: VariantRow): Record<string, string> {
  return Object.fromEntries(
    variant.optionValues.map(({ optionValue }) => [optionValue.option.name, optionValue.value]),
  );
}

function currentPrice(
  variant: {
    prices: {
      priceCents: bigint;
      compareAtPriceCents: bigint | null;
      currency: string;
      validFrom: Date | null;
      validTo: Date | null;
    }[];
  },
  now: Date,
): PriceView | null {
  const price = variant.prices.find((candidate) => isCurrentPrice(candidate, now));
  if (price === undefined) return null;
  return {
    priceCents: Number(price.priceCents),
    compareAtPriceCents: price.compareAtPriceCents === null ? null : Number(price.compareAtPriceCents),
    currency: price.currency,
  };
}

function isOnSale(variant: { erpStatus: string; isSellable: boolean }): boolean {
  return variant.erpStatus === 'active' && variant.isSellable;
}

function priceRange(prices: (PriceView | null)[]): PriceRangeView | null {
  const known = prices.filter((price): price is PriceView => price !== null);
  if (known.length === 0) return null;
  const cheapest = known.reduce((min, price) => (price.priceCents < min.priceCents ? price : min));
  return {
    minCents: cheapest.priceCents,
    maxCents: Math.max(...known.map((price) => price.priceCents)),
    compareAtPriceCents: cheapest.compareAtPriceCents,
    currency: cheapest.currency,
  };
}

function mediaView(row: {
  id: string;
  url: string;
  altText: string;
  variantId: string | null;
  position: number;
}) {
  return { id: row.id, url: row.url, altText: row.altText, variantId: row.variantId, position: row.position };
}

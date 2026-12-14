import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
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
  type StoreProductSummary,
  type StoreSearch,
} from '../../application/queries';
import { DEFAULT_PRICE_LIST, isCurrentPrice, PRODUCT_REDIRECT } from './catalog-persistence';

const SEO_DESCRIPTION_FALLBACK = 160;

const VARIANTS_WITH_PRICES = {
  orderBy: { position: 'asc' },
  include: {
    prices: { where: { priceListCode: DEFAULT_PRICE_LIST } },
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

  async storeSearch(criteria: StoreSearch, now: Date): Promise<Page<StoreProductSummary> | null> {
    let categoryFilter: Prisma.ProductWhereInput = {};
    if (criteria.categorySlug !== undefined) {
      const all = await this.prisma.category.findMany();
      const visible = visibleCategories(all);
      const root = visible.find((category) => category.slug === criteria.categorySlug);
      if (root === undefined) return null;
      const subtree = visible
        .filter((category) => category.path === root.path || category.path.startsWith(`${root.path}/`))
        .map((category) => category.id);
      categoryFilter = {
        OR: [
          { primaryCategoryId: { in: subtree } },
          { categories: { some: { categoryId: { in: subtree } } } },
        ],
      };
    }
    const where: Prisma.ProductWhereInput = { publicationStatus: 'published', ...categoryFilter };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
        include: {
          brand: true,
          media: { where: { variantId: null }, orderBy: { position: 'asc' }, take: 1 },
          variants: { include: { prices: { where: { priceListCode: DEFAULT_PRICE_LIST } } } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        slug: row.slug,
        subtitle: row.subtitle,
        brand: row.brand?.name ?? null,
        image: row.media[0] ? { url: row.media[0].url, altText: row.media[0].altText } : null,
        price: priceRange(row.variants.filter(isOnSale).map((variant) => currentPrice(variant, now))),
      })),
      page: criteria.page,
      pageSize: criteria.pageSize,
      total,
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

    // Variantes visibles: activas en el ERP. Comprables: además vendibles y con precio vigente.
    const variants = row.variants
      .filter((variant) => variant.erpStatus === 'active')
      .map((variant) => {
        const price = currentPrice(variant, now);
        return {
          id: variant.id,
          sku: variant.sku,
          title: variant.title,
          optionValues: optionValues(variant),
          price,
          purchasable: variant.isSellable && price !== null,
        };
      });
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
        price: priceRange(variants.filter((variant) => variant.purchasable).map((variant) => variant.price)),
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

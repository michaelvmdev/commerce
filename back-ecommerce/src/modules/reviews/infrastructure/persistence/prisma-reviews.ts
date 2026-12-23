import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type BackofficeReviewDetail,
  type BackofficeReviewFilter,
  type BackofficeReviewSummary,
  type CustomerReviewView,
  type DeliveredPurchase,
  type PublicReviewFilter,
  type PublicReviewSort,
  type PublicReviewView,
  type PurchaseLedger,
  type RatingSettingsRow,
  type RatingSettingsStore,
  type ReviewableProduct,
  type ReviewQueries,
  type ReviewRepository,
  type ReviewRequestCandidate,
  type ReviewRequestStore,
  type SaveOptions,
} from '../../application/ports';
import { type ModerationFlag } from '../../domain/moderation';
import {
  type FitSummary,
  type RatingSettings,
  type RatingSummary,
  type ReviewFit,
  summarizeRatings,
} from '../../domain/rating';
import {
  type AspectRating,
  PUBLIC_REVIEW_STATUSES,
  type RejectionCode,
  type ReportReason,
  Review,
  type ReviewAspect,
  type ReviewStatus,
} from '../../domain/review';

type Tx = Prisma.TransactionClient;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const PUBLIC = [...PUBLIC_REVIEW_STATUSES];

const include = { aspectRatings: true } satisfies Prisma.ReviewInclude;
type ReviewRow = Prisma.ReviewGetPayload<{ include: typeof include }>;

const aspectsOf = (rows: readonly { aspect: string; rating: number }[]): AspectRating[] =>
  rows
    .map((row) => ({ aspect: row.aspect as ReviewAspect, rating: row.rating }))
    .sort((a, b) => a.aspect.localeCompare(b.aspect));

function toDomain(row: ReviewRow): Review {
  return Review.restore({
    id: row.id,
    productId: row.productId,
    variantId: row.variantId,
    customerId: row.customerId,
    orderLineId: row.orderLineId,
    displayName: row.displayName,
    content: {
      rating: row.rating,
      title: row.title,
      body: row.body,
      fit: row.fit as ReviewFit | null,
      wouldRecommend: row.wouldRecommend,
      aspects: aspectsOf(row.aspectRatings),
    },
    status: row.status as ReviewStatus,
    flags: row.moderationFlags as ModerationFlag[],
    rejection:
      row.rejectionCode === null
        ? null
        : { code: row.rejectionCode as RejectionCode, reason: row.rejectionReason ?? '' },
    moderatedAt: row.moderatedAt,
    moderatedByStaffId: row.moderatedByStaffId,
    response:
      row.responseBody === null || row.respondedAt === null || row.respondedByStaffId === null
        ? null
        : { body: row.responseBody, at: row.respondedAt, staffId: row.respondedByStaffId },
    isVerifiedPurchase: row.isVerifiedPurchase,
    isIncentivized: row.isIncentivized,
    helpfulYes: row.helpfulYes,
    helpfulNo: row.helpfulNo,
    publishedAt: row.publishedAt,
    editedAt: row.editedAt,
    createdAt: row.createdAt,
    version: row.version,
  });
}

/** Columnas que cambian con la edición y la moderación (producto, cliente y línea no cambian). */
function mutable(review: Review) {
  const s = review.snapshot();
  return {
    rating: s.content.rating,
    title: s.content.title,
    body: s.content.body,
    fit: s.content.fit,
    wouldRecommend: s.content.wouldRecommend,
    status: s.status,
    moderationFlags: [...s.flags],
    rejectionCode: s.rejection?.code ?? null,
    rejectionReason: s.rejection?.reason ?? null,
    moderatedAt: s.moderatedAt,
    moderatedByStaffId: s.moderatedByStaffId,
    responseBody: s.response?.body ?? null,
    respondedAt: s.response?.at ?? null,
    respondedByStaffId: s.response?.staffId ?? null,
    publishedAt: s.publishedAt,
    editedAt: s.editedAt,
  };
}

// ─── Valoración del producto ─────────────────────────────────────────────────

function settingsOf(row: { mean_rating: Prisma.Decimal | string; confidence_weight: number } | undefined) {
  return row === undefined
    ? null
    : { meanRating: Number(row.mean_rating), confidenceWeight: Number(row.confidence_weight) };
}

/**
 * Recalcula la valoración desnormalizada de un producto con su fila **bloqueada** (dos decisiones a
 * la vez no se pisan). Los parámetros son los de su categoría principal o, si no tiene, los globales.
 * No toca `version` ni `updated_at`: no es una edición de la ficha.
 */
export async function refreshProductRating(tx: Tx, productId: string): Promise<void> {
  const [product] = await tx.$queryRaw<{ primary_category_id: string | null }[]>`
    SELECT primary_category_id FROM products WHERE id = ${productId}::uuid FOR UPDATE`;
  if (product === undefined) return;
  const ratings = await tx.$queryRaw<{ rating: number; fit: string | null }[]>`
    SELECT rating, fit FROM reviews
     WHERE product_id = ${productId}::uuid AND status::text = ANY(${PUBLIC}::text[])`;
  const [settings] = await tx.$queryRaw<{ mean_rating: Prisma.Decimal; confidence_weight: number }[]>`
    SELECT mean_rating, confidence_weight FROM rating_settings
     WHERE scope = 'global' OR scope = ${product.primary_category_id ?? ''}
     ORDER BY (scope = 'global') LIMIT 1`;
  const summary = summarizeRatings(
    ratings.map((row) => ({ rating: Number(row.rating), fit: row.fit as ReviewFit | null })),
    settingsOf(settings),
  );
  await tx.$executeRaw`
    UPDATE products
       SET rating_count = ${summary.count},
           rating_average = ${summary.average},
           rating_bayesian = ${summary.bayesian},
           rating_histogram = ${JSON.stringify(summary.histogram)}::jsonb,
           fit_summary = ${summary.fit === null ? null : JSON.stringify(summary.fit)}::jsonb
     WHERE id = ${productId}::uuid`;
}

const EMPTY_HISTOGRAM = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 } as const;

function summaryOf(row: {
  ratingCount: number;
  ratingAverage: Prisma.Decimal | null;
  ratingBayesian: Prisma.Decimal | null;
  ratingHistogram: Prisma.JsonValue;
  fitSummary: Prisma.JsonValue;
}): RatingSummary {
  const histogram = { ...EMPTY_HISTOGRAM, ...((row.ratingHistogram ?? {}) as Record<string, number>) };
  return {
    count: row.ratingCount,
    average: row.ratingAverage === null ? null : Number(row.ratingAverage),
    bayesian: row.ratingBayesian === null ? null : Number(row.ratingBayesian),
    histogram: {
      '1': Number(histogram['1']),
      '2': Number(histogram['2']),
      '3': Number(histogram['3']),
      '4': Number(histogram['4']),
      '5': Number(histogram['5']),
    },
    fit: (row.fitSummary as FitSummary | null) ?? null,
  };
}

// ─── Repositorio ─────────────────────────────────────────────────────────────

@Injectable()
export class PrismaReviewRepository implements ReviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Review | null> {
    const row = await this.prisma.review.findUnique({ where: { id }, include });
    return row === null ? null : toDomain(row);
  }

  async create(review: Review): Promise<boolean> {
    const s = review.snapshot();
    try {
      await this.prisma.review.create({
        data: {
          id: s.id,
          productId: s.productId,
          variantId: s.variantId,
          customerId: s.customerId,
          orderLineId: s.orderLineId,
          displayName: s.displayName,
          isVerifiedPurchase: s.isVerifiedPurchase,
          isIncentivized: s.isIncentivized,
          createdAt: s.createdAt,
          ...mutable(review),
          aspectRatings: { create: s.content.aspects.map((a) => ({ aspect: a.aspect, rating: a.rating })) },
        },
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async save(review: Review, expectedVersion: number, options: SaveOptions = {}): Promise<boolean> {
    const s = review.snapshot();
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Primero el producto (lo bloquea el recálculo): mismo orden en toda decisión.
        await tx.$queryRaw`SELECT id FROM products WHERE id = ${s.productId}::uuid FOR UPDATE`;
        const updated = await tx.review.updateMany({
          where: { id: s.id, version: expectedVersion },
          data: { ...mutable(review), version: { increment: 1 } },
        });
        if (updated.count === 0) throw new ConcurrencyConflictError('Review', s.id);
        await tx.reviewAspectRating.deleteMany({ where: { reviewId: s.id } });
        if (s.content.aspects.length > 0) {
          await tx.reviewAspectRating.createMany({
            data: s.content.aspects.map((a) => ({ reviewId: s.id, aspect: a.aspect, rating: a.rating })),
          });
        }
        if (options.report !== undefined) {
          const report = options.report;
          const existing = await tx.reviewReport.findUnique({
            where: { reviewId_reporterCustomerId: { reviewId: s.id, reporterCustomerId: report.customerId } },
            select: { id: true },
          });
          if (existing !== null) throw new AlreadyReported();
          await tx.reviewReport.create({
            data: {
              id: report.id,
              reviewId: s.id,
              reporterCustomerId: report.customerId,
              reason: report.reason,
              details: report.details,
            },
          });
        }
        if (options.resolveReports !== undefined) {
          await tx.reviewReport.updateMany({
            where: { reviewId: s.id, status: 'open' },
            data: {
              status: options.resolveReports.resolution,
              resolvedAt: options.resolveReports.at,
              resolvedByStaffId: options.resolveReports.staffId,
            },
          });
        }
        await refreshProductRating(tx, s.productId);
        review.persistedAs(expectedVersion + 1);
        return true;
      });
    } catch (error) {
      if (error instanceof AlreadyReported || (options.report !== undefined && isUniqueViolation(error))) {
        return false;
      }
      throw error;
    }
  }

  async delete(review: Review, expectedVersion: number): Promise<void> {
    const s = review.snapshot();
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${s.productId}::uuid FOR UPDATE`;
      const deleted = await tx.review.deleteMany({ where: { id: s.id, version: expectedVersion } });
      if (deleted.count === 0) throw new ConcurrencyConflictError('Review', s.id);
      await refreshProductRating(tx, s.productId);
    });
  }

  async vote(
    reviewId: string,
    customerId: string,
    helpful: boolean | null,
  ): Promise<{ yes: number; no: number }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM reviews WHERE id = ${reviewId}::uuid FOR UPDATE`;
      if (helpful === null) {
        await tx.reviewVote.deleteMany({ where: { reviewId, customerId } });
      } else {
        await tx.reviewVote.upsert({
          where: { reviewId_customerId: { reviewId, customerId } },
          create: { reviewId, customerId, helpful },
          update: { helpful },
        });
      }
      const [counts] = await tx.$queryRaw<{ yes: number; no: number }[]>`
        SELECT count(*) FILTER (WHERE helpful)::int AS yes, count(*) FILTER (WHERE NOT helpful)::int AS no
          FROM review_votes WHERE review_id = ${reviewId}::uuid`;
      const yes = counts?.yes ?? 0;
      const no = counts?.no ?? 0;
      await tx.review.update({ where: { id: reviewId }, data: { helpfulYes: yes, helpfulNo: no } });
      return { yes, no };
    });
  }
}

class AlreadyReported extends Error {}

// ─── Compras verificadas ─────────────────────────────────────────────────────

interface DeliveredRow {
  order_line_id: string;
  order_id: string;
  order_number: bigint;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  delivered_at: Date;
}

/**
 * Líneas sin regalos de pedidos no cancelados del cliente que aparecen en un despacho **entregado**
 * (proyección de `ShipmentDelivered`, con los ids de línea en `items`).
 */
const deliveredLinesSql = (customerId: string) => Prisma.sql`
  SELECT ol.id AS order_line_id, o.id AS order_id, o.number AS order_number, ol.product_id, ol.variant_id,
         ol.product_title, ol.variant_title, max(s.delivered_at) AS delivered_at
    FROM order_lines ol
    JOIN orders o ON o.id = ol.order_id
    JOIN order_shipments s ON s.order_id = o.id AND s.status = 'delivered' AND s.delivered_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.items) i WHERE i->>'orderLineId' = ol.id::text)
   WHERE o.customer_id = ${customerId}::uuid AND o.status <> 'cancelled'
     AND ol.product_id IS NOT NULL AND NOT ol.is_gift
   GROUP BY ol.id, o.id`;

const purchaseOf = (row: DeliveredRow): DeliveredPurchase => ({
  orderLineId: row.order_line_id,
  orderId: row.order_id,
  orderNumber: Number(row.order_number),
  productId: row.product_id,
  variantId: row.variant_id,
  productTitle: row.product_title,
  variantTitle: row.variant_title,
  deliveredAt: row.delivered_at,
});

@Injectable()
export class PrismaPurchaseLedger implements PurchaseLedger {
  constructor(private readonly prisma: PrismaService) {}

  async deliveredLine(customerId: string, productId: string): Promise<DeliveredPurchase | null> {
    const [row] = await this.prisma.$queryRaw<DeliveredRow[]>`
      SELECT * FROM (${deliveredLinesSql(customerId)}) d
       WHERE d.product_id = ${productId}::uuid
       ORDER BY d.delivered_at DESC, d.order_line_id LIMIT 1`;
    return row === undefined ? null : purchaseOf(row);
  }

  async pendingForCustomer(customerId: string): Promise<ReviewableProduct[]> {
    const rows = await this.prisma.$queryRaw<
      (DeliveredRow & { slug: string; listing_title: string; published: boolean; image_url: string | null })[]
    >`
      SELECT DISTINCT ON (d.product_id) d.*, p.slug, p.title AS listing_title,
             p.publication_status = 'published' AS published,
             (SELECT m.url FROM product_media m WHERE m.product_id = p.id AND m.variant_id IS NULL
               ORDER BY m.position LIMIT 1) AS image_url
        FROM (${deliveredLinesSql(customerId)}) d
        JOIN products p ON p.id = d.product_id
       WHERE NOT EXISTS (SELECT 1 FROM reviews r WHERE r.customer_id = ${customerId}::uuid AND r.product_id = d.product_id)
       ORDER BY d.product_id, d.delivered_at DESC`;
    return rows
      .map((row) => ({
        ...purchaseOf(row),
        productTitle: row.listing_title,
        slug: row.slug,
        imageUrl: row.image_url,
        published: row.published,
      }))
      .sort((a, b) => b.deliveredAt.getTime() - a.deliveredAt.getTime());
  }

  async author(customerId: string): Promise<{ firstName: string | null; lastName: string | null } | null> {
    return this.prisma.customer.findFirst({
      where: { id: customerId, status: 'active' },
      select: { firstName: true, lastName: true },
    });
  }
}

// ─── Lecturas ────────────────────────────────────────────────────────────────

/** Límite inferior de Wilson al 95 % (z = 1,96), igual que `wilsonLowerBound` del dominio. */
const WILSON = Prisma.sql`CASE WHEN r.helpful_yes + r.helpful_no = 0 THEN 0 ELSE (
    (r.helpful_yes::float8 / (r.helpful_yes + r.helpful_no) + 1.9208 / (r.helpful_yes + r.helpful_no))
    - 1.96 * sqrt((r.helpful_yes::float8 / (r.helpful_yes + r.helpful_no)
                   * (1 - r.helpful_yes::float8 / (r.helpful_yes + r.helpful_no))
                   + 0.9604 / (r.helpful_yes + r.helpful_no)) / (r.helpful_yes + r.helpful_no))
  ) / (1 + 3.8416 / (r.helpful_yes + r.helpful_no)) END`;

const PUBLIC_ORDER: Record<PublicReviewSort, Prisma.Sql> = {
  helpful: Prisma.sql`${WILSON} DESC, r.published_at DESC, r.id`,
  recent: Prisma.sql`r.published_at DESC, r.id`,
  rating_desc: Prisma.sql`r.rating DESC, r.published_at DESC, r.id`,
  rating_asc: Prisma.sql`r.rating ASC, r.published_at DESC, r.id`,
};

const viewInclude = {
  aspectRatings: true,
  orderLine: { select: { variantTitle: true, order: { select: { id: true, number: true } } } },
  product: { select: { title: true, slug: true } },
} satisfies Prisma.ReviewInclude;
type ViewRow = Prisma.ReviewGetPayload<{ include: typeof viewInclude }>;

const responseOf = (row: { responseBody: string | null; respondedAt: Date | null }) =>
  row.responseBody === null || row.respondedAt === null
    ? null
    : { body: row.responseBody, at: row.respondedAt };

function customerViewOf(row: ViewRow): CustomerReviewView {
  return {
    id: row.id,
    productId: row.productId,
    productTitle: row.product.title,
    productSlug: row.product.slug,
    variantTitle: row.orderLine?.variantTitle ?? null,
    status: row.status as ReviewStatus,
    rating: row.rating,
    title: row.title,
    body: row.body,
    fit: row.fit as ReviewFit | null,
    wouldRecommend: row.wouldRecommend,
    aspects: aspectsOf(row.aspectRatings),
    rejectionReason: row.rejectionReason,
    response: responseOf(row),
    helpfulYes: row.helpfulYes,
    helpfulNo: row.helpfulNo,
    publishedAt: row.publishedAt,
    editedAt: row.editedAt,
    createdAt: row.createdAt,
    version: row.version,
  };
}

@Injectable()
export class PrismaReviewQueries implements ReviewQueries {
  constructor(private readonly prisma: PrismaService) {}

  async publishedProductId(slug: string): Promise<string | null> {
    const row = await this.prisma.product.findFirst({
      where: { slug, publicationStatus: 'published' },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async productSummary(productId: string): Promise<RatingSummary> {
    const row = await this.prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: {
        ratingCount: true,
        ratingAverage: true,
        ratingBayesian: true,
        ratingHistogram: true,
        fitSummary: true,
      },
    });
    return summaryOf(row);
  }

  async publicReviews(filter: PublicReviewFilter): Promise<{ items: PublicReviewView[]; total: number }> {
    const where = Prisma.sql`r.product_id = ${filter.productId}::uuid AND r.status::text = ANY(${PUBLIC}::text[])
      ${filter.rating === null ? Prisma.empty : Prisma.sql`AND r.rating = ${filter.rating}`}`;
    const [ranked, [count]] = await this.prisma.$transaction([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM reviews r WHERE ${where}
         ORDER BY ${PUBLIC_ORDER[filter.sort]}
         LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
      this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM reviews r WHERE ${where}`,
    ]);
    const ids = ranked.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await this.prisma.review.findMany({ where: { id: { in: ids } }, include: viewInclude });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = ids.flatMap((id) => {
      const row = byId.get(id);
      if (row === undefined || row.publishedAt === null) return [];
      return [
        {
          id: row.id,
          displayName: row.displayName,
          rating: row.rating,
          title: row.title,
          body: row.body,
          fit: row.fit as ReviewFit | null,
          wouldRecommend: row.wouldRecommend,
          aspects: aspectsOf(row.aspectRatings),
          variantTitle: row.orderLine?.variantTitle ?? null,
          isVerifiedPurchase: row.isVerifiedPurchase,
          isIncentivized: row.isIncentivized,
          helpfulYes: row.helpfulYes,
          helpfulNo: row.helpfulNo,
          response: responseOf(row),
          publishedAt: row.publishedAt,
          editedAt: row.editedAt,
        },
      ];
    });
    return { items, total: count?.n ?? 0 };
  }

  async publicReview(reviewId: string): Promise<{ id: string; customerId: string } | null> {
    return this.prisma.review.findFirst({
      where: { id: reviewId, status: { in: PUBLIC } },
      select: { id: true, customerId: true },
    });
  }

  async forCustomer(customerId: string): Promise<CustomerReviewView[]> {
    const rows = await this.prisma.review.findMany({
      where: { customerId },
      include: viewInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map(customerViewOf);
  }

  async backofficeList(
    filter: BackofficeReviewFilter,
  ): Promise<{ items: BackofficeReviewSummary[]; total: number }> {
    const like = filter.q === null ? null : `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const conditions = [
      filter.status === null ? Prisma.empty : Prisma.sql`AND r.status::text = ${filter.status}`,
      filter.productId === null ? Prisma.empty : Prisma.sql`AND r.product_id = ${filter.productId}::uuid`,
      filter.rating === null ? Prisma.empty : Prisma.sql`AND r.rating = ${filter.rating}`,
      filter.reported
        ? Prisma.sql`AND EXISTS (SELECT 1 FROM review_reports rr WHERE rr.review_id = r.id AND rr.status = 'open')`
        : Prisma.empty,
      filter.flagged ? Prisma.sql`AND cardinality(r.moderation_flags) > 0` : Prisma.empty,
      like === null
        ? Prisma.empty
        : Prisma.sql`AND (r.title ILIKE ${like} OR r.body ILIKE ${like} OR p.title ILIKE ${like} OR c.email ILIKE ${like})`,
    ];
    const from = Prisma.sql`FROM reviews r JOIN products p ON p.id = r.product_id JOIN customers c ON c.id = r.customer_id
      WHERE TRUE ${Prisma.join(conditions, ' ')}`;
    const [rows, [count]] = await this.prisma.$transaction([
      this.prisma.$queryRaw<
        {
          id: string;
          product_id: string;
          product_title: string;
          email: string;
          display_name: string;
          status: string;
          rating: number;
          title: string | null;
          body: string | null;
          moderation_flags: string[];
          open_reports: number;
          created_at: Date;
          edited_at: Date | null;
        }[]
      >`
        SELECT r.id, r.product_id, p.title AS product_title, c.email, r.display_name, r.status::text AS status,
               r.rating, r.title, r.body, r.moderation_flags, r.created_at, r.edited_at,
               (SELECT count(*)::int FROM review_reports rr WHERE rr.review_id = r.id AND rr.status = 'open') AS open_reports
          ${from}
         ORDER BY (r.status IN ('pending', 'flagged')) DESC,
                  CASE WHEN r.status IN ('pending', 'flagged') THEN coalesce(r.edited_at, r.created_at) END ASC,
                  coalesce(r.edited_at, r.created_at) DESC, r.id
         LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
      this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n ${from}`,
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        productId: row.product_id,
        productTitle: row.product_title,
        customerEmail: row.email,
        displayName: row.display_name,
        status: row.status as ReviewStatus,
        rating: Number(row.rating),
        title: row.title,
        excerpt: row.body === null ? null : row.body.length > 160 ? `${row.body.slice(0, 157)}…` : row.body,
        flags: row.moderation_flags,
        openReports: Number(row.open_reports),
        createdAt: row.created_at,
        editedAt: row.edited_at,
      })),
      total: count?.n ?? 0,
    };
  }

  async backofficeDetail(reviewId: string): Promise<BackofficeReviewDetail | null> {
    const row = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        ...viewInclude,
        customer: { select: { email: true } },
        reports: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (row === null) return null;
    return {
      ...customerViewOf(row),
      customerId: row.customerId,
      customerEmail: row.customer.email,
      displayName: row.displayName,
      orderId: row.orderLine?.order.id ?? null,
      orderNumber: row.orderLine === null ? null : Number(row.orderLine.order.number),
      flags: row.moderationFlags,
      rejectionCode: row.rejectionCode as RejectionCode | null,
      moderatedAt: row.moderatedAt,
      moderatedByStaffId: row.moderatedByStaffId,
      respondedByStaffId: row.respondedByStaffId,
      reports: row.reports.map((report) => ({
        id: report.id,
        reason: report.reason as ReportReason,
        details: report.details,
        status: report.status as 'open' | 'dismissed' | 'upheld',
        createdAt: report.createdAt,
        resolvedAt: report.resolvedAt,
      })),
    };
  }
}

// ─── Parámetros del promedio bayesiano ───────────────────────────────────────

@Injectable()
export class PrismaRatingSettingsStore implements RatingSettingsStore {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<RatingSettingsRow[]> {
    const rows = await this.prisma.ratingSetting.findMany();
    return rows
      .map((row) => ({
        scope: row.scope,
        meanRating: Number(row.meanRating),
        confidenceWeight: row.confidenceWeight,
        updatedAt: row.updatedAt,
      }))
      .sort((a, b) =>
        a.scope === 'global' ? -1 : b.scope === 'global' ? 1 : a.scope.localeCompare(b.scope),
      );
  }

  async perProduct(): Promise<{ count: number; sum: number }[]> {
    return this.prisma.$queryRaw<{ count: number; sum: number }[]>`
      SELECT count(*)::int AS count, sum(rating)::int AS sum FROM reviews
       WHERE status::text = ANY(${PUBLIC}::text[]) GROUP BY product_id`;
  }

  async categoryExists(categoryId: string): Promise<boolean> {
    return (await this.prisma.category.count({ where: { id: categoryId } })) > 0;
  }

  async upsert(scope: string, settings: RatingSettings): Promise<void> {
    await this.prisma.ratingSetting.upsert({
      where: { scope },
      create: { scope, meanRating: settings.meanRating, confidenceWeight: settings.confidenceWeight },
      update: { meanRating: settings.meanRating, confidenceWeight: settings.confidenceWeight },
    });
  }

  async remove(scope: string): Promise<boolean> {
    return (await this.prisma.ratingSetting.deleteMany({ where: { scope } })).count > 0;
  }

  async recomputeAll(): Promise<number> {
    const products = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM products p
       WHERE p.rating_count > 0 OR EXISTS (SELECT 1 FROM reviews r WHERE r.product_id = p.id)
       ORDER BY p.id`;
    for (const product of products) {
      await this.prisma.$transaction((tx) => refreshProductRating(tx, product.id));
    }
    return products.length;
  }
}

// ─── Solicitud de reseña ─────────────────────────────────────────────────────

@Injectable()
export class PrismaReviewRequestStore implements ReviewRequestStore {
  constructor(private readonly prisma: PrismaService) {}

  async candidates(deliveredFrom: Date, deliveredTo: Date, limit: number): Promise<ReviewRequestCandidate[]> {
    const rows = await this.prisma.$queryRaw<
      {
        order_id: string;
        order_number: bigint;
        customer_id: string;
        email: string;
        first_name: string | null;
        products: { productId: string; title: string; slug: string }[];
      }[]
    >`
      WITH delivered AS (
        SELECT o.id, o.number, o.customer_id, c.email, c.first_name, max(s.delivered_at) AS last_delivered
          FROM orders o
          JOIN customers c ON c.id = o.customer_id AND c.status = 'active'
          JOIN order_shipments s ON s.order_id = o.id
         WHERE o.status IN ('confirmed', 'completed') AND o.fulfillment_status = 'delivered'
           AND NOT EXISTS (SELECT 1 FROM review_requests rq WHERE rq.order_id = o.id)
         GROUP BY o.id, c.id
        HAVING bool_and(s.status = 'delivered' AND s.delivered_at IS NOT NULL)
      )
      SELECT d.id AS order_id, d.number AS order_number, d.customer_id, d.email, d.first_name, x.products
        FROM delivered d
        CROSS JOIN LATERAL (
          SELECT json_agg(json_build_object('productId', q.id, 'title', q.title, 'slug', q.slug) ORDER BY q.title) AS products
            FROM (SELECT DISTINCT p.id, p.title, p.slug
                    FROM order_lines ol
                    JOIN products p ON p.id = ol.product_id AND p.publication_status = 'published'
                   WHERE ol.order_id = d.id AND NOT ol.is_gift
                     AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.customer_id = d.customer_id AND r.product_id = p.id)) q
        ) x
       WHERE d.last_delivered >= ${deliveredFrom} AND d.last_delivered <= ${deliveredTo} AND x.products IS NOT NULL
       ORDER BY d.last_delivered, d.id
       LIMIT ${limit}`;
    return rows.map((row) => ({
      orderId: row.order_id,
      orderNumber: Number(row.order_number),
      customerId: row.customer_id,
      email: row.email,
      firstName: row.first_name,
      products: row.products,
    }));
  }

  async record(
    candidate: ReviewRequestCandidate,
    status: 'sent' | 'duplicate' | 'suppressed' | 'failed',
    notificationLogId: string | null,
    at: Date,
  ): Promise<void> {
    await this.prisma.reviewRequest.createMany({
      data: [
        {
          orderId: candidate.orderId,
          customerId: candidate.customerId,
          status,
          productCount: candidate.products.length,
          notificationLogId,
          requestedAt: at,
        },
      ],
      skipDuplicates: true,
    });
  }
}

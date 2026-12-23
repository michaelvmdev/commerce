import { type RatingSettings, type RatingSummary, type ReviewFit } from '../domain/rating';
import {
  type AspectRating,
  type RejectionCode,
  type ReportReason,
  type ReportResolution,
  type Review,
  type ReviewStatus,
} from '../domain/review';

/** Una línea entregada de un pedido del cliente: lo que lo hace comprador verificado. */
export interface DeliveredPurchase {
  readonly orderLineId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly productId: string;
  readonly variantId: string | null;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly deliveredAt: Date;
}

export interface PurchaseLedger {
  /**
   * La línea entregada más reciente del producto en un pedido no cancelado del cliente (sin
   * regalos), o null si nunca la recibió.
   */
  deliveredLine(customerId: string, productId: string): Promise<DeliveredPurchase | null>;
  /** Productos entregados que el cliente aún no reseñó (uno por producto, el más reciente). */
  pendingForCustomer(customerId: string): Promise<ReviewableProduct[]>;
  /** Nombre y apellido del cliente para el nombre visible (null si no existe o no está activo). */
  author(customerId: string): Promise<{ firstName: string | null; lastName: string | null } | null>;
}

export interface ReviewableProduct extends DeliveredPurchase {
  readonly slug: string;
  readonly imageUrl: string | null;
  /** La ficha se ve en la tienda. */
  readonly published: boolean;
}

export interface NewReport {
  readonly id: string;
  readonly customerId: string;
  readonly reason: ReportReason;
  readonly details: string | null;
}

export interface SaveOptions {
  /** Reporte de otro cliente que se guarda junto (409 `reviews.already_reported` si ya reportó). */
  readonly report?: NewReport;
  /** Cierra los reportes abiertos (`dismissed` al mantenerla, `upheld` al rechazarla). */
  readonly resolveReports?: {
    readonly resolution: ReportResolution;
    readonly staffId: string;
    readonly at: Date;
  };
}

export interface ReviewRepository {
  findById(id: string): Promise<Review | null>;
  /** 409 `reviews.already_reviewed` (índice único por cliente y producto) se informa como `false`. */
  create(review: Review): Promise<boolean>;
  /**
   * En una transacción: guarda con concurrencia optimista (`ConcurrencyConflictError`), aplica las
   * opciones y **recalcula la valoración del producto** con el producto bloqueado.
   * Devuelve `false` si el reporte ya existía (nada se guarda).
   */
  save(review: Review, expectedVersion: number, options?: SaveOptions): Promise<boolean>;
  /** La borra (votos, reportes y aspectos con ella) y recalcula la valoración. */
  delete(review: Review, expectedVersion: number): Promise<void>;
  /**
   * Voto «útil» (true/false) o null para quitarlo; recuenta los votos de la reseña en la misma
   * transacción. No cambia la versión (no es una edición).
   */
  vote(reviewId: string, customerId: string, helpful: boolean | null): Promise<{ yes: number; no: number }>;
}

// ─── Lecturas ────────────────────────────────────────────────────────────────

export const PUBLIC_REVIEW_SORTS = ['helpful', 'recent', 'rating_desc', 'rating_asc'] as const;
export type PublicReviewSort = (typeof PUBLIC_REVIEW_SORTS)[number];

export interface PublicReviewView {
  readonly id: string;
  readonly displayName: string;
  readonly rating: number;
  readonly title: string | null;
  readonly body: string | null;
  readonly fit: ReviewFit | null;
  readonly wouldRecommend: boolean | null;
  readonly aspects: readonly AspectRating[];
  /** «M / Rojo»: la variante que compró (de la línea del pedido). */
  readonly variantTitle: string | null;
  readonly isVerifiedPurchase: boolean;
  readonly isIncentivized: boolean;
  readonly helpfulYes: number;
  readonly helpfulNo: number;
  readonly response: { readonly body: string; readonly at: Date } | null;
  readonly publishedAt: Date;
  readonly editedAt: Date | null;
}

export interface PublicReviewFilter {
  readonly productId: string;
  readonly rating: number | null;
  readonly sort: PublicReviewSort;
  readonly page: number;
  readonly pageSize: number;
}

export interface CustomerReviewView {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly productSlug: string;
  readonly variantTitle: string | null;
  readonly status: ReviewStatus;
  readonly rating: number;
  readonly title: string | null;
  readonly body: string | null;
  readonly fit: ReviewFit | null;
  readonly wouldRecommend: boolean | null;
  readonly aspects: readonly AspectRating[];
  readonly rejectionReason: string | null;
  readonly response: { readonly body: string; readonly at: Date } | null;
  readonly helpfulYes: number;
  readonly helpfulNo: number;
  readonly publishedAt: Date | null;
  readonly editedAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
}

export interface BackofficeReviewFilter {
  readonly status: ReviewStatus | null;
  readonly productId: string | null;
  readonly rating: number | null;
  /** Solo con reportes abiertos. */
  readonly reported: boolean;
  /** Solo con marcas de los filtros automáticos. */
  readonly flagged: boolean;
  /** Texto de la reseña, producto o correo del autor. */
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface BackofficeReviewSummary {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly customerEmail: string;
  readonly displayName: string;
  readonly status: ReviewStatus;
  readonly rating: number;
  readonly title: string | null;
  readonly excerpt: string | null;
  readonly flags: readonly string[];
  readonly openReports: number;
  readonly createdAt: Date;
  readonly editedAt: Date | null;
}

export interface ReviewReportView {
  readonly id: string;
  readonly reason: ReportReason;
  readonly details: string | null;
  readonly status: 'open' | 'dismissed' | 'upheld';
  readonly createdAt: Date;
  readonly resolvedAt: Date | null;
}

export interface BackofficeReviewDetail extends CustomerReviewView {
  readonly customerId: string;
  readonly customerEmail: string;
  readonly displayName: string;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly flags: readonly string[];
  readonly rejectionCode: RejectionCode | null;
  readonly moderatedAt: Date | null;
  readonly moderatedByStaffId: string | null;
  readonly respondedByStaffId: string | null;
  readonly reports: readonly ReviewReportView[];
}

export interface ReviewQueries {
  /** Id de la ficha publicada con ese slug (null si no existe o no está publicada). */
  publishedProductId(slug: string): Promise<string | null>;
  productSummary(productId: string): Promise<RatingSummary>;
  publicReviews(filter: PublicReviewFilter): Promise<{ items: PublicReviewView[]; total: number }>;
  /** Una reseña visible en la tienda (para votar o reportar). */
  publicReview(reviewId: string): Promise<{ id: string; customerId: string } | null>;
  forCustomer(customerId: string): Promise<CustomerReviewView[]>;
  /** Las que esperan decisión (pendientes y reportadas) primero, de la más antigua a la más nueva. */
  backofficeList(
    filter: BackofficeReviewFilter,
  ): Promise<{ items: BackofficeReviewSummary[]; total: number }>;
  backofficeDetail(reviewId: string): Promise<BackofficeReviewDetail | null>;
}

// ─── Parámetros del promedio bayesiano ───────────────────────────────────────

export interface RatingSettingsRow extends RatingSettings {
  /** `global` o el id de una categoría. */
  readonly scope: string;
  readonly updatedAt: Date;
}

export interface RatingSettingsStore {
  list(): Promise<RatingSettingsRow[]>;
  /** Cantidad y suma de las reseñas visibles por producto (para sugerir `m` y `C`). */
  perProduct(): Promise<{ count: number; sum: number }[]>;
  categoryExists(categoryId: string): Promise<boolean>;
  upsert(scope: string, settings: RatingSettings): Promise<void>;
  remove(scope: string): Promise<boolean>;
  /** Recalcula la valoración de todos los productos con reseñas o con valoración guardada. */
  recomputeAll(): Promise<number>;
}

// ─── Solicitud de reseña por correo ──────────────────────────────────────────

export interface ReviewRequestCandidate {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly customerId: string;
  readonly email: string;
  readonly firstName: string | null;
  /** Productos entregados del pedido que el cliente aún no reseñó. */
  readonly products: readonly { readonly productId: string; readonly title: string; readonly slug: string }[];
}

export interface ReviewRequestStore {
  /**
   * Pedidos de clientes activos con todo entregado entre `deliveredFrom` y `deliveredTo`, sin
   * solicitud y con algo por reseñar (el más antiguo primero).
   */
  candidates(deliveredFrom: Date, deliveredTo: Date, limit: number): Promise<ReviewRequestCandidate[]>;
  /**
   * Registra la solicitud del pedido con el resultado del envío (una por pedido: si otra corrida ya
   * la registró, no cambia nada; el correo tampoco se repite por su clave de idempotencia).
   */
  record(
    candidate: ReviewRequestCandidate,
    status: 'sent' | 'duplicate' | 'suppressed' | 'failed',
    notificationLogId: string | null,
    at: Date,
  ): Promise<void>;
}

export const REVIEW_REPOSITORY = Symbol('ReviewRepository');
export const PURCHASE_LEDGER = Symbol('PurchaseLedger');
export const REVIEW_QUERIES = Symbol('ReviewQueries');
export const RATING_SETTINGS_STORE = Symbol('RatingSettingsStore');
export const REVIEW_REQUEST_STORE = Symbol('ReviewRequestStore');

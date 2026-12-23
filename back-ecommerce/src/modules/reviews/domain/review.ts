import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

import { type ModerationFlag, screenText } from './moderation';
import { type ReviewFit } from './rating';

/**
 * Reseña de producto (doc 07 §1). Solo la escribe un **comprador verificado** (una línea entregada
 * de ese producto en un pedido suyo) y hay una por cliente y producto. Nace `pending` con las
 * marcas de los filtros automáticos y la publica un moderador; si el cliente la edita, vuelve a
 * moderación. Un reporte de otro cliente la deja `flagged` (sigue visible hasta que se decida).
 * Se rechaza **solo** por la guía de contenido, nunca por ser negativa (DL 1044).
 */
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'flagged';
export const REVIEW_STATUSES: readonly ReviewStatus[] = ['pending', 'approved', 'rejected', 'flagged'];
/** Las que ve la tienda y cuentan en la valoración del producto. */
export const PUBLIC_REVIEW_STATUSES: readonly ReviewStatus[] = ['approved', 'flagged'];

export const REVIEW_FITS: readonly ReviewFit[] = ['small', 'true_to_size', 'large'];
export const REVIEW_ASPECTS = ['quality', 'value', 'comfort'] as const;
export type ReviewAspect = (typeof REVIEW_ASPECTS)[number];

/** Guía de contenido pública: los únicos motivos para rechazar. */
export const REJECTION_CODES = ['offensive', 'personal_data', 'spam', 'unrelated', 'other'] as const;
export type RejectionCode = (typeof REJECTION_CODES)[number];
const REJECTION_LABELS: Record<RejectionCode, string> = {
  offensive: 'Contenido ofensivo',
  personal_data: 'Incluye datos personales',
  spam: 'Spam o publicidad',
  unrelated: 'No trata sobre el producto',
  other: 'Otro motivo',
};

export const REPORT_REASONS = ['offensive', 'personal_data', 'spam', 'unrelated', 'fake', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REVIEW_LIMITS = {
  title: 160,
  bodyMin: 20,
  body: 5_000,
  responseMin: 2,
  response: 2_000,
  rejectionNote: 250,
  reportDetails: 1_000,
} as const;

export interface AspectRating {
  readonly aspect: ReviewAspect;
  readonly rating: number;
}

export interface ReviewContent {
  readonly rating: number;
  readonly title: string | null;
  readonly body: string | null;
  readonly fit: ReviewFit | null;
  readonly wouldRecommend: boolean | null;
  readonly aspects: readonly AspectRating[];
}

/** Lo que manda el cliente, sin validar. */
export interface ReviewContentInput {
  readonly rating: number;
  readonly title?: string | null;
  readonly body?: string | null;
  readonly fit?: string | null;
  readonly wouldRecommend?: boolean | null;
  readonly aspects?: readonly { readonly aspect: string; readonly rating: number }[];
}

export interface StoreResponse {
  readonly body: string;
  readonly at: Date;
  readonly staffId: string;
}

export interface ReviewProps {
  readonly id: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly customerId: string;
  /** La línea entregada que la hace compra verificada. */
  readonly orderLineId: string | null;
  readonly displayName: string;
  readonly content: ReviewContent;
  readonly status: ReviewStatus;
  readonly flags: readonly ModerationFlag[];
  readonly rejection: { readonly code: RejectionCode; readonly reason: string } | null;
  readonly moderatedAt: Date | null;
  readonly moderatedByStaffId: string | null;
  readonly response: StoreResponse | null;
  readonly isVerifiedPurchase: boolean;
  readonly isIncentivized: boolean;
  readonly helpfulYes: number;
  readonly helpfulNo: number;
  readonly publishedAt: Date | null;
  readonly editedAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
}

const isRating = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 5;
const clean = (text: string | null | undefined): string => (text ?? '').trim().replace(/[ \t]+/g, ' ');

/** Valida y normaliza el contenido; junta todos los problemas en `details.problems`. */
export function validateContent(input: ReviewContentInput): Result<ReviewContent, DomainError> {
  const problems: { field: string; message: string }[] = [];
  if (!isRating(input.rating)) problems.push({ field: 'rating', message: 'Elige de 1 a 5 estrellas' });
  const title = clean(input.title);
  if (title.length > REVIEW_LIMITS.title) {
    problems.push({ field: 'title', message: `El título admite hasta ${REVIEW_LIMITS.title} caracteres` });
  }
  const body = (input.body ?? '').trim();
  if (body.length > 0 && (body.length < REVIEW_LIMITS.bodyMin || body.length > REVIEW_LIMITS.body)) {
    problems.push({
      field: 'body',
      message: `Cuéntanos un poco más: de ${REVIEW_LIMITS.bodyMin} a ${REVIEW_LIMITS.body} caracteres`,
    });
  }
  const fit = input.fit ?? null;
  if (fit !== null && !(REVIEW_FITS as readonly string[]).includes(fit)) {
    problems.push({ field: 'fit', message: 'Ajuste de talla desconocido' });
  }
  const aspects: AspectRating[] = [];
  for (const [index, aspect] of (input.aspects ?? []).entries()) {
    if (!(REVIEW_ASPECTS as readonly string[]).includes(aspect.aspect)) {
      problems.push({ field: `aspects[${index}]`, message: 'Aspecto desconocido' });
    } else if (aspects.some((known) => known.aspect === aspect.aspect)) {
      problems.push({ field: `aspects[${index}]`, message: 'Ese aspecto ya está calificado' });
    } else if (!isRating(aspect.rating)) {
      problems.push({ field: `aspects[${index}]`, message: 'Elige de 1 a 5 estrellas' });
    } else {
      aspects.push({ aspect: aspect.aspect as ReviewAspect, rating: aspect.rating });
    }
  }
  if (problems.length > 0) {
    return err(DomainError.validation('reviews.invalid_review', 'Revisa tu reseña', { problems }));
  }
  return ok({
    rating: input.rating,
    title: title.length > 0 ? title : null,
    body: body.length > 0 ? body : null,
    fit: fit as ReviewFit | null,
    wouldRecommend: input.wouldRecommend ?? null,
    aspects,
  });
}

export function rejectionLabel(code: RejectionCode): string {
  return REJECTION_LABELS[code];
}

export interface NewReview {
  readonly id: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly customerId: string;
  readonly orderLineId: string;
  readonly displayName: string;
  readonly content: ReviewContentInput;
  readonly now: Date;
}

/** Qué hacer con los reportes abiertos al decidir sobre la reseña. */
export type ReportResolution = 'dismissed' | 'upheld';

export class Review extends AggregateRoot<string> {
  private constructor(private props: ReviewProps) {
    super(props.id);
  }

  static restore(props: ReviewProps): Review {
    return new Review(props);
  }

  static write(input: NewReview): Result<Review, DomainError> {
    const content = validateContent(input.content);
    if (!content.ok) return content;
    return ok(
      new Review({
        id: input.id,
        productId: input.productId,
        variantId: input.variantId,
        customerId: input.customerId,
        orderLineId: input.orderLineId,
        displayName: input.displayName,
        content: content.value,
        status: 'pending',
        flags: screenText(content.value.title, content.value.body),
        rejection: null,
        moderatedAt: null,
        moderatedByStaffId: null,
        response: null,
        isVerifiedPurchase: true,
        isIncentivized: false,
        helpfulYes: 0,
        helpfulNo: 0,
        publishedAt: null,
        editedAt: null,
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  get status(): ReviewStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get productId(): string {
    return this.props.productId;
  }
  get isPublic(): boolean {
    return PUBLIC_REVIEW_STATUSES.includes(this.props.status);
  }

  snapshot(): ReviewProps {
    return this.props;
  }

  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  belongsTo(customerId: string): boolean {
    return this.props.customerId === customerId;
  }

  /** El autor la cambia: vuelve a moderación (también si estaba rechazada) y deja de verse. */
  edit(input: ReviewContentInput, now: Date): Result<void, DomainError> {
    const content = validateContent(input);
    if (!content.ok) return content;
    this.props = {
      ...this.props,
      content: content.value,
      status: 'pending',
      flags: screenText(content.value.title, content.value.body),
      rejection: null,
      publishedAt: null,
      editedAt: now,
    };
    return ok(undefined);
  }

  /** Se publica. Una reportada que se mantiene conserva su fecha de publicación. */
  approve(staffId: string, now: Date): Result<ReportResolution, DomainError> {
    if (this.props.status === 'approved') {
      return err(DomainError.conflict('reviews.already_approved', 'La reseña ya está publicada'));
    }
    this.props = {
      ...this.props,
      status: 'approved',
      rejection: null,
      publishedAt: this.props.status === 'flagged' ? (this.props.publishedAt ?? now) : now,
      moderatedAt: now,
      moderatedByStaffId: staffId,
    };
    return ok('dismissed');
  }

  /** Se rechaza por la guía de contenido; con «otro motivo», la nota es obligatoria. */
  reject(
    staffId: string,
    code: RejectionCode,
    note: string | null,
    now: Date,
  ): Result<ReportResolution, DomainError> {
    if (this.props.status === 'rejected') {
      return err(DomainError.conflict('reviews.already_rejected', 'La reseña ya está rechazada'));
    }
    const text = clean(note);
    if (
      !(REJECTION_CODES as readonly string[]).includes(code) ||
      (code === 'other' && text.length < 3) ||
      text.length > REVIEW_LIMITS.rejectionNote
    ) {
      return err(
        DomainError.validation(
          'reviews.invalid_rejection',
          'Elige un motivo de la guía de contenido (con «otro», explica cuál; hasta 250 caracteres)',
        ),
      );
    }
    this.props = {
      ...this.props,
      status: 'rejected',
      rejection: { code, reason: text.length > 0 ? text : REJECTION_LABELS[code] },
      publishedAt: null,
      moderatedAt: now,
      moderatedByStaffId: staffId,
    };
    return ok('upheld');
  }

  /** Otro cliente la reportó: una publicada queda `flagged` (visible) hasta que se revise. */
  flag(): boolean {
    if (this.props.status !== 'approved') return false;
    this.props = { ...this.props, status: 'flagged' };
    return true;
  }

  /** Respuesta pública de la tienda (una por reseña; responder de nuevo la reemplaza). */
  respond(staffId: string, body: string, now: Date): Result<void, DomainError> {
    if (this.props.status === 'rejected') {
      return err(DomainError.conflict('reviews.rejected', 'No se responde una reseña rechazada'));
    }
    const text = body.trim();
    if (text.length < REVIEW_LIMITS.responseMin || text.length > REVIEW_LIMITS.response) {
      return err(
        DomainError.validation('reviews.invalid_response', 'La respuesta admite de 2 a 2 000 caracteres'),
      );
    }
    this.props = { ...this.props, response: { body: text, at: now, staffId } };
    return ok(undefined);
  }

  removeResponse(): Result<void, DomainError> {
    if (this.props.response === null) {
      return err(DomainError.conflict('reviews.no_response', 'La reseña no tiene respuesta'));
    }
    this.props = { ...this.props, response: null };
    return ok(undefined);
  }
}

export function validateReport(
  reason: string,
  details: string | null,
): Result<{ reason: ReportReason; details: string | null }, DomainError> {
  const text = (details ?? '').trim();
  if (!(REPORT_REASONS as readonly string[]).includes(reason) || text.length > REVIEW_LIMITS.reportDetails) {
    return err(
      DomainError.validation(
        'reviews.invalid_report',
        'Elige un motivo (el detalle admite hasta 1 000 caracteres)',
      ),
    );
  }
  if (reason === 'other' && text.length < 3) {
    return err(DomainError.validation('reviews.invalid_report', 'Cuéntanos qué tiene de malo la reseña'));
  }
  return ok({ reason: reason as ReportReason, details: text.length > 0 ? text : null });
}

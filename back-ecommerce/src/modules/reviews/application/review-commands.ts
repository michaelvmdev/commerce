import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { displayNameOf } from '../domain/moderation';
import { type RatingSettings, type RatingSummary, suggestedSettings } from '../domain/rating';
import {
  type RejectionCode,
  Review,
  type ReviewContentInput,
  type ReviewProps,
  validateReport,
} from '../domain/review';
import {
  type BackofficeReviewDetail,
  type BackofficeReviewFilter,
  type BackofficeReviewSummary,
  type CustomerReviewView,
  PURCHASE_LEDGER,
  type PublicReviewSort,
  type PublicReviewView,
  type PurchaseLedger,
  RATING_SETTINGS_STORE,
  type RatingSettingsRow,
  type RatingSettingsStore,
  REVIEW_QUERIES,
  REVIEW_REPOSITORY,
  type ReviewableProduct,
  type ReviewQueries,
  type ReviewRepository,
} from './ports';

const notFound = () => err(DomainError.notFound('reviews.not_found', 'No encontramos esa reseña'));

const versionMismatch = (currentVersion: number) =>
  err(DomainError.conflict('reviews.version_mismatch', 'La reseña cambió; recárgala', { currentVersion }));

/** Guarda y traduce el conflicto de versión al error del módulo. */
async function saveOrConflict<T>(
  run: () => Promise<T>,
  expectedVersion: number,
): Promise<Result<T, DomainError>> {
  try {
    return ok(await run());
  } catch (error) {
    if (error instanceof ConcurrencyConflictError) return versionMismatch(expectedVersion);
    throw error;
  }
}

// ─── Cliente: sus reseñas ────────────────────────────────────────────────────

export class ListMyReviewsQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(ListMyReviewsQuery)
export class ListMyReviewsHandler implements IQueryHandler<ListMyReviewsQuery, CustomerReviewView[]> {
  constructor(@Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries) {}

  async execute(query: ListMyReviewsQuery): Promise<CustomerReviewView[]> {
    return this.queries.forCustomer(query.customerId);
  }
}

export class ListReviewableProductsQuery {
  constructor(readonly customerId: string) {}
}

/** Lo entregado que el cliente aún puede reseñar (solo fichas visibles en la tienda). */
@QueryHandler(ListReviewableProductsQuery)
export class ListReviewableProductsHandler implements IQueryHandler<
  ListReviewableProductsQuery,
  ReviewableProduct[]
> {
  constructor(@Inject(PURCHASE_LEDGER) private readonly purchases: PurchaseLedger) {}

  async execute(query: ListReviewableProductsQuery): Promise<ReviewableProduct[]> {
    return (await this.purchases.pendingForCustomer(query.customerId)).filter((product) => product.published);
  }
}

async function customerView(
  queries: ReviewQueries,
  customerId: string,
  reviewId: string,
): Promise<CustomerReviewView> {
  const view = (await queries.forCustomer(customerId)).find((review) => review.id === reviewId);
  if (view === undefined) throw new Error(`Reseña ${reviewId} no encontrada tras guardarla`);
  return view;
}

export class WriteReviewCommand {
  constructor(
    readonly customerId: string,
    readonly productId: string,
    readonly content: ReviewContentInput,
  ) {}
}

/**
 * El comprador verificado escribe su reseña: se toma la última línea entregada del producto y
 * queda `pending` hasta que la modere el personal.
 */
@CommandHandler(WriteReviewCommand)
export class WriteReviewHandler implements ICommandHandler<
  WriteReviewCommand,
  Result<CustomerReviewView, DomainError>
> {
  constructor(
    @Inject(REVIEW_REPOSITORY) private readonly reviews: ReviewRepository,
    @Inject(PURCHASE_LEDGER) private readonly purchases: PurchaseLedger,
    @Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: WriteReviewCommand): Promise<Result<CustomerReviewView, DomainError>> {
    const author = await this.purchases.author(cmd.customerId);
    if (author === null) {
      return err(DomainError.notFound('customers.not_found', 'No encontramos tu cuenta'));
    }
    const purchase = await this.purchases.deliveredLine(cmd.customerId, cmd.productId);
    if (purchase === null) {
      return err(
        DomainError.businessRule(
          'reviews.not_verified_purchase',
          'Solo puedes reseñar un producto que compraste y ya recibiste',
        ),
      );
    }
    const written = Review.write({
      id: this.ids.next(),
      productId: purchase.productId,
      variantId: purchase.variantId,
      customerId: cmd.customerId,
      orderLineId: purchase.orderLineId,
      displayName: displayNameOf(author.firstName, author.lastName),
      content: cmd.content,
      now: this.clock.now(),
    });
    if (!written.ok) return written;
    if (!(await this.reviews.create(written.value))) {
      return err(
        DomainError.conflict(
          'reviews.already_reviewed',
          'Ya reseñaste este producto: puedes editar tu reseña',
        ),
      );
    }
    return ok(await customerView(this.queries, cmd.customerId, written.value.id));
  }
}

async function ownReview(
  reviews: ReviewRepository,
  customerId: string,
  reviewId: string,
): Promise<Result<Review, DomainError>> {
  const review = await reviews.findById(reviewId);
  return review === null || !review.belongsTo(customerId) ? notFound() : ok(review);
}

export class EditReviewCommand {
  constructor(
    readonly customerId: string,
    readonly reviewId: string,
    readonly expectedVersion: number,
    readonly content: ReviewContentInput,
  ) {}
}

/** El autor la edita: vuelve a moderación y la valoración del producto se recalcula sin ella. */
@CommandHandler(EditReviewCommand)
export class EditReviewHandler implements ICommandHandler<
  EditReviewCommand,
  Result<CustomerReviewView, DomainError>
> {
  constructor(
    @Inject(REVIEW_REPOSITORY) private readonly reviews: ReviewRepository,
    @Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: EditReviewCommand): Promise<Result<CustomerReviewView, DomainError>> {
    const found = await ownReview(this.reviews, cmd.customerId, cmd.reviewId);
    if (!found.ok) return found;
    const review = found.value;
    if (review.version !== cmd.expectedVersion) return versionMismatch(cmd.expectedVersion);
    const edited = review.edit(cmd.content, this.clock.now());
    if (!edited.ok) return edited;
    const saved = await saveOrConflict(
      () => this.reviews.save(review, cmd.expectedVersion),
      cmd.expectedVersion,
    );
    if (!saved.ok) return saved;
    return ok(await customerView(this.queries, cmd.customerId, review.snapshot().id));
  }
}

export class DeleteReviewCommand {
  constructor(
    readonly customerId: string,
    readonly reviewId: string,
    readonly expectedVersion: number,
  ) {}
}

/** El autor retira su reseña (con sus votos y reportes); podrá escribir otra. */
@CommandHandler(DeleteReviewCommand)
export class DeleteReviewHandler implements ICommandHandler<DeleteReviewCommand, Result<void, DomainError>> {
  constructor(@Inject(REVIEW_REPOSITORY) private readonly reviews: ReviewRepository) {}

  async execute(cmd: DeleteReviewCommand): Promise<Result<void, DomainError>> {
    const found = await ownReview(this.reviews, cmd.customerId, cmd.reviewId);
    if (!found.ok) return found;
    if (found.value.version !== cmd.expectedVersion) return versionMismatch(cmd.expectedVersion);
    return saveOrConflict(() => this.reviews.delete(found.value, cmd.expectedVersion), cmd.expectedVersion);
  }
}

// ─── Tienda: lo público ──────────────────────────────────────────────────────

export interface ProductReviewsPage {
  readonly productId: string;
  readonly summary: RatingSummary;
  readonly items: readonly PublicReviewView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly sort: PublicReviewSort;
}

export class GetProductReviewsQuery {
  constructor(
    readonly slug: string,
    readonly filter: {
      readonly rating: number | null;
      readonly sort: PublicReviewSort;
      readonly page: number;
      readonly pageSize: number;
    },
  ) {}
}

@QueryHandler(GetProductReviewsQuery)
export class GetProductReviewsHandler implements IQueryHandler<
  GetProductReviewsQuery,
  Result<ProductReviewsPage, DomainError>
> {
  constructor(@Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries) {}

  async execute(query: GetProductReviewsQuery): Promise<Result<ProductReviewsPage, DomainError>> {
    const productId = await this.queries.publishedProductId(query.slug);
    if (productId === null) {
      return err(DomainError.notFound('catalog.product_not_found', 'No encontramos ese producto'));
    }
    const [summary, page] = await Promise.all([
      this.queries.productSummary(productId),
      this.queries.publicReviews({ productId, ...query.filter }),
    ]);
    return ok({
      productId,
      summary,
      items: page.items,
      total: page.total,
      page: query.filter.page,
      pageSize: query.filter.pageSize,
      sort: query.filter.sort,
    });
  }
}

async function publicReviewOf(
  queries: ReviewQueries,
  customerId: string,
  reviewId: string,
): Promise<Result<void, DomainError>> {
  const review = await queries.publicReview(reviewId);
  if (review === null) return notFound();
  if (review.customerId === customerId) {
    return err(
      DomainError.businessRule('reviews.own_review', 'No puedes votar ni reportar tu propia reseña'),
    );
  }
  return ok(undefined);
}

export class VoteReviewCommand {
  constructor(
    readonly customerId: string,
    readonly reviewId: string,
    /** null quita el voto. */
    readonly helpful: boolean | null,
  ) {}
}

/** «¿Te fue útil?»: un voto por cliente y reseña, que se puede cambiar o quitar. */
@CommandHandler(VoteReviewCommand)
export class VoteReviewHandler implements ICommandHandler<
  VoteReviewCommand,
  Result<{ helpfulYes: number; helpfulNo: number }, DomainError>
> {
  constructor(
    @Inject(REVIEW_REPOSITORY) private readonly reviews: ReviewRepository,
    @Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries,
  ) {}

  async execute(
    cmd: VoteReviewCommand,
  ): Promise<Result<{ helpfulYes: number; helpfulNo: number }, DomainError>> {
    const allowed = await publicReviewOf(this.queries, cmd.customerId, cmd.reviewId);
    if (!allowed.ok) return allowed;
    const counts = await this.reviews.vote(cmd.reviewId, cmd.customerId, cmd.helpful);
    return ok({ helpfulYes: counts.yes, helpfulNo: counts.no });
  }
}

export class ReportReviewCommand {
  constructor(
    readonly customerId: string,
    readonly reviewId: string,
    readonly reason: string,
    readonly details: string | null,
  ) {}
}

const REPORT_ATTEMPTS = 3;

/**
 * Otro cliente la reporta: queda `flagged` (sigue visible) para que la revise un moderador. Si la
 * reseña cambia mientras tanto se vuelve a intentar: el cliente no tiene versión que mandar.
 */
@CommandHandler(ReportReviewCommand)
export class ReportReviewHandler implements ICommandHandler<ReportReviewCommand, Result<void, DomainError>> {
  constructor(
    @Inject(REVIEW_REPOSITORY) private readonly reviews: ReviewRepository,
    @Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: ReportReviewCommand): Promise<Result<void, DomainError>> {
    const report = validateReport(cmd.reason, cmd.details);
    if (!report.ok) return report;
    const allowed = await publicReviewOf(this.queries, cmd.customerId, cmd.reviewId);
    if (!allowed.ok) return allowed;
    for (let attempt = 1; ; attempt++) {
      const review = await this.reviews.findById(cmd.reviewId);
      if (review === null || !review.isPublic) return notFound();
      const version = review.version;
      review.flag();
      try {
        const saved = await this.reviews.save(review, version, {
          report: { id: this.ids.next(), customerId: cmd.customerId, ...report.value },
        });
        if (!saved) {
          return err(DomainError.conflict('reviews.already_reported', 'Ya reportaste esta reseña'));
        }
        return ok(undefined);
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError) || attempt >= REPORT_ATTEMPTS) throw error;
      }
    }
  }
}

// ─── Backoffice: moderación ──────────────────────────────────────────────────

export class ListBackofficeReviewsQuery {
  constructor(readonly filter: BackofficeReviewFilter) {}
}

@QueryHandler(ListBackofficeReviewsQuery)
export class ListBackofficeReviewsHandler implements IQueryHandler<
  ListBackofficeReviewsQuery,
  { items: BackofficeReviewSummary[]; total: number }
> {
  constructor(@Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries) {}

  async execute(
    query: ListBackofficeReviewsQuery,
  ): Promise<{ items: BackofficeReviewSummary[]; total: number }> {
    return this.queries.backofficeList(query.filter);
  }
}

export class GetBackofficeReviewQuery {
  constructor(readonly reviewId: string) {}
}

@QueryHandler(GetBackofficeReviewQuery)
export class GetBackofficeReviewHandler implements IQueryHandler<
  GetBackofficeReviewQuery,
  Result<BackofficeReviewDetail, DomainError>
> {
  constructor(@Inject(REVIEW_QUERIES) private readonly queries: ReviewQueries) {}

  async execute(query: GetBackofficeReviewQuery): Promise<Result<BackofficeReviewDetail, DomainError>> {
    const detail = await this.queries.backofficeDetail(query.reviewId);
    return detail === null ? notFound() : ok(detail);
  }
}

export type ModerationDecision =
  | { readonly approve: true }
  | { readonly approve: false; readonly code: RejectionCode; readonly note: string | null };

export class ModerateReviewCommand {
  constructor(
    readonly reviewId: string,
    readonly staffId: string,
    readonly expectedVersion: number,
    readonly decision: ModerationDecision,
  ) {}
}

/**
 * Publica o rechaza (por la guía de contenido). Los reportes abiertos se cierran con la decisión y
 * la valoración del producto se recalcula en la misma transacción.
 */
@CommandHandler(ModerateReviewCommand)
export class ModerateReviewHandler implements ICommandHandler<
  ModerateReviewCommand,
  Result<ReviewProps, DomainError>
> {
  constructor(
    @Inject(REVIEW_REPOSITORY) private readonly reviews: ReviewRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ModerateReviewCommand): Promise<Result<ReviewProps, DomainError>> {
    const review = await this.reviews.findById(cmd.reviewId);
    if (review === null) return notFound();
    if (review.version !== cmd.expectedVersion) return versionMismatch(cmd.expectedVersion);
    const now = this.clock.now();
    const decided = cmd.decision.approve
      ? review.approve(cmd.staffId, now)
      : review.reject(cmd.staffId, cmd.decision.code, cmd.decision.note, now);
    if (!decided.ok) return decided;
    const saved = await saveOrConflict(
      () =>
        this.reviews.save(review, cmd.expectedVersion, {
          resolveReports: { resolution: decided.value, staffId: cmd.staffId, at: now },
        }),
      cmd.expectedVersion,
    );
    return saved.ok ? ok(review.snapshot()) : saved;
  }
}

export class RespondReviewCommand {
  constructor(
    readonly reviewId: string,
    readonly staffId: string,
    readonly expectedVersion: number,
    /** null quita la respuesta. */
    readonly body: string | null,
  ) {}
}

/** Respuesta pública de la tienda (sobre todo a las negativas, doc 07 §1.5). */
@CommandHandler(RespondReviewCommand)
export class RespondReviewHandler implements ICommandHandler<
  RespondReviewCommand,
  Result<ReviewProps, DomainError>
> {
  constructor(
    @Inject(REVIEW_REPOSITORY) private readonly reviews: ReviewRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: RespondReviewCommand): Promise<Result<ReviewProps, DomainError>> {
    const review = await this.reviews.findById(cmd.reviewId);
    if (review === null) return notFound();
    if (review.version !== cmd.expectedVersion) return versionMismatch(cmd.expectedVersion);
    const changed =
      cmd.body === null ? review.removeResponse() : review.respond(cmd.staffId, cmd.body, this.clock.now());
    if (!changed.ok) return changed;
    const saved = await saveOrConflict(
      () => this.reviews.save(review, cmd.expectedVersion),
      cmd.expectedVersion,
    );
    return saved.ok ? ok(review.snapshot()) : saved;
  }
}

// ─── Backoffice: parámetros del promedio bayesiano ───────────────────────────

export interface RatingSettingsOverview {
  readonly settings: readonly RatingSettingsRow[];
  /** `m` = promedio del catálogo y `C` = mediana de reseñas por producto (null sin reseñas). */
  readonly suggested: RatingSettings | null;
}

export class GetRatingSettingsQuery {}

@QueryHandler(GetRatingSettingsQuery)
export class GetRatingSettingsHandler implements IQueryHandler<
  GetRatingSettingsQuery,
  RatingSettingsOverview
> {
  constructor(@Inject(RATING_SETTINGS_STORE) private readonly store: RatingSettingsStore) {}

  async execute(): Promise<RatingSettingsOverview> {
    const [settings, perProduct] = await Promise.all([this.store.list(), this.store.perProduct()]);
    return { settings, suggested: suggestedSettings(perProduct) };
  }
}

export const GLOBAL_RATING_SCOPE = 'global';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SetRatingSettingsCommand {
  constructor(
    /** `global` o el id de una categoría (pesa sobre su categoría principal). */
    readonly scope: string,
    readonly settings: RatingSettings,
  ) {}
}

/** Cambia `m` y `C` de un ámbito y recalcula la valoración de todos los productos. */
@CommandHandler(SetRatingSettingsCommand)
export class SetRatingSettingsHandler implements ICommandHandler<
  SetRatingSettingsCommand,
  Result<{ recomputed: number }, DomainError>
> {
  constructor(@Inject(RATING_SETTINGS_STORE) private readonly store: RatingSettingsStore) {}

  async execute(cmd: SetRatingSettingsCommand): Promise<Result<{ recomputed: number }, DomainError>> {
    const { meanRating, confidenceWeight } = cmd.settings;
    if (
      !Number.isFinite(meanRating) ||
      meanRating < 1 ||
      meanRating > 5 ||
      Math.abs(Math.round(meanRating * 100) - meanRating * 100) > 1e-6 ||
      !Number.isInteger(confidenceWeight) ||
      confidenceWeight < 0 ||
      confidenceWeight > 10_000
    ) {
      return err(
        DomainError.validation(
          'reviews.invalid_settings',
          'El promedio va de 1 a 5 con 2 decimales y el peso es un entero de 0 a 10 000',
        ),
      );
    }
    if (cmd.scope !== GLOBAL_RATING_SCOPE) {
      if (!UUID.test(cmd.scope) || !(await this.store.categoryExists(cmd.scope))) {
        return err(DomainError.notFound('catalog.category_not_found', 'No encontramos esa categoría'));
      }
    }
    await this.store.upsert(cmd.scope, cmd.settings);
    return ok({ recomputed: await this.store.recomputeAll() });
  }
}

export class RemoveRatingSettingsCommand {
  constructor(readonly scope: string) {}
}

/** Quita los parámetros de una categoría (vuelve a regir los globales); los globales no se quitan. */
@CommandHandler(RemoveRatingSettingsCommand)
export class RemoveRatingSettingsHandler implements ICommandHandler<
  RemoveRatingSettingsCommand,
  Result<{ recomputed: number }, DomainError>
> {
  constructor(@Inject(RATING_SETTINGS_STORE) private readonly store: RatingSettingsStore) {}

  async execute(cmd: RemoveRatingSettingsCommand): Promise<Result<{ recomputed: number }, DomainError>> {
    if (cmd.scope === GLOBAL_RATING_SCOPE) {
      return err(
        DomainError.businessRule('reviews.global_settings_required', 'Los parámetros globales no se quitan'),
      );
    }
    if (!(await this.store.remove(cmd.scope))) {
      return err(
        DomainError.notFound('reviews.settings_not_found', 'Esa categoría no tiene parámetros propios'),
      );
    }
    return ok({ recomputed: await this.store.recomputeAll() });
  }
}

export class RecomputeRatingsCommand {}

/** Recalcula la valoración de todos los productos (p. ej. tras una corrección en la BD). */
@CommandHandler(RecomputeRatingsCommand)
export class RecomputeRatingsHandler implements ICommandHandler<
  RecomputeRatingsCommand,
  { recomputed: number }
> {
  constructor(@Inject(RATING_SETTINGS_STORE) private readonly store: RatingSettingsStore) {}

  async execute(): Promise<{ recomputed: number }> {
    return { recomputed: await this.store.recomputeAll() };
  }
}

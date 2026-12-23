import { Inject, Injectable } from '@nestjs/common';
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

import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { displayNameOf } from '../domain/moderation';
import { ProductQuestion } from '../domain/question';
import { type RejectionCode } from '../domain/review';
import { PURCHASE_LEDGER, type PurchaseLedger, REVIEW_QUERIES, type ReviewQueries } from './ports';
import {
  type BackofficeQuestionDetail,
  type BackofficeQuestionFilter,
  type BackofficeQuestionSummary,
  type CustomerQuestionView,
  type PublicQuestionSort,
  type PublicQuestionView,
  QUESTION_QUERIES,
  QUESTION_REPOSITORY,
  type QuestionQueries,
  type QuestionRepository,
} from './question-ports';
import { REVIEW_REQUEST_SETTINGS, type ReviewRequestSettings } from './review-requests';

const notFound = () => err(DomainError.notFound('questions.not_found', 'No encontramos esa pregunta'));
const productNotFound = () =>
  err(DomainError.notFound('catalog.product_not_found', 'No encontramos ese producto'));
const versionMismatch = (currentVersion: number) =>
  err(
    DomainError.conflict('questions.version_mismatch', 'La pregunta cambió; recárgala', { currentVersion }),
  );

/** Guarda y traduce el conflicto de versión al error del módulo. */
async function saveOrConflict(
  run: () => Promise<void>,
  currentVersion: number,
): Promise<Result<void, DomainError>> {
  try {
    await run();
    return ok(undefined);
  } catch (error) {
    if (error instanceof ConcurrencyConflictError) return versionMismatch(currentVersion);
    throw error;
  }
}

/**
 * Avisa a quien preguntó de cada respuesta recién publicada (plantilla `question_answered`, clave
 * `question_answered:<respuesta>`). Sin cuenta activa no se avisa. Nunca corta la operación.
 */
@Injectable()
export class QuestionAnswerNotifications {
  constructor(
    @Inject(QUESTION_QUERIES) private readonly queries: QuestionQueries,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(REVIEW_REQUEST_SETTINGS) private readonly settings: ReviewRequestSettings,
  ) {}

  async answered(question: ProductQuestion, answerIds: readonly string[]): Promise<void> {
    if (answerIds.length === 0) return;
    const contact = await this.queries.contact(question.snapshot().id);
    if (contact === null) return;
    const base = this.settings.storefrontUrl.replace(/\/+$/, '');
    for (const answerId of answerIds) {
      const answer = question.snapshot().answers.find((candidate) => candidate.id === answerId);
      if (answer === undefined) continue;
      await this.notifier.notify({
        template: 'question_answered',
        to: contact.email,
        customerId: question.snapshot().customerId ?? undefined,
        idempotencyKey: `question_answered:${answerId}`,
        source: { type: 'product_question', id: question.snapshot().id },
        variables: {
          customerName: contact.firstName ?? 'cliente',
          productTitle: contact.productTitle,
          question: question.snapshot().body,
          answer: answer.body,
          answeredByStore: answer.author.type === 'staff',
          productUrl: `${base}/productos/${contact.productSlug}#preguntas`,
        },
      });
    }
  }
}

// ─── Tienda y cliente ────────────────────────────────────────────────────────

export interface ProductQuestionsPage {
  readonly productId: string;
  readonly items: readonly PublicQuestionView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly sort: PublicQuestionSort;
}

export class GetProductQuestionsQuery {
  constructor(
    readonly slug: string,
    readonly filter: { readonly sort: PublicQuestionSort; readonly page: number; readonly pageSize: number },
  ) {}
}

@QueryHandler(GetProductQuestionsQuery)
export class GetProductQuestionsHandler implements IQueryHandler<
  GetProductQuestionsQuery,
  Result<ProductQuestionsPage, DomainError>
> {
  constructor(
    @Inject(REVIEW_QUERIES) private readonly products: ReviewQueries,
    @Inject(QUESTION_QUERIES) private readonly queries: QuestionQueries,
  ) {}

  async execute(query: GetProductQuestionsQuery): Promise<Result<ProductQuestionsPage, DomainError>> {
    const productId = await this.products.publishedProductId(query.slug);
    if (productId === null) return productNotFound();
    const page = await this.queries.publicQuestions({ productId, ...query.filter });
    return ok({ productId, ...page, ...query.filter });
  }
}

export class AskQuestionCommand {
  constructor(
    readonly customerId: string,
    readonly slug: string,
    readonly body: string,
  ) {}
}

/** Un cliente con cuenta pregunta sobre una ficha publicada; se ve cuando la modera el personal. */
@CommandHandler(AskQuestionCommand)
export class AskQuestionHandler implements ICommandHandler<
  AskQuestionCommand,
  Result<CustomerQuestionView, DomainError>
> {
  constructor(
    @Inject(QUESTION_REPOSITORY) private readonly questions: QuestionRepository,
    @Inject(QUESTION_QUERIES) private readonly queries: QuestionQueries,
    @Inject(REVIEW_QUERIES) private readonly products: ReviewQueries,
    @Inject(PURCHASE_LEDGER) private readonly customers: PurchaseLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: AskQuestionCommand): Promise<Result<CustomerQuestionView, DomainError>> {
    const productId = await this.products.publishedProductId(cmd.slug);
    if (productId === null) return productNotFound();
    const author = await this.customers.author(cmd.customerId);
    if (author === null) return err(DomainError.notFound('customers.not_found', 'No encontramos tu cuenta'));
    const asked = ProductQuestion.ask({
      id: this.ids.next(),
      productId,
      customerId: cmd.customerId,
      displayName: displayNameOf(author.firstName, author.lastName),
      body: cmd.body,
      now: this.clock.now(),
    });
    if (!asked.ok) return asked;
    await this.questions.create(asked.value);
    const view = (await this.queries.forCustomer(cmd.customerId)).find(
      (question) => question.id === asked.value.snapshot().id,
    );
    if (view === undefined) throw new Error('Pregunta no encontrada tras guardarla');
    return ok(view);
  }
}

export class ListMyQuestionsQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(ListMyQuestionsQuery)
export class ListMyQuestionsHandler implements IQueryHandler<ListMyQuestionsQuery, CustomerQuestionView[]> {
  constructor(@Inject(QUESTION_QUERIES) private readonly queries: QuestionQueries) {}

  async execute(query: ListMyQuestionsQuery): Promise<CustomerQuestionView[]> {
    return this.queries.forCustomer(query.customerId);
  }
}

export class DeleteMyQuestionCommand {
  constructor(
    readonly customerId: string,
    readonly questionId: string,
    readonly expectedVersion: number,
  ) {}
}

/** Quien preguntó la retira (con sus respuestas). */
@CommandHandler(DeleteMyQuestionCommand)
export class DeleteMyQuestionHandler implements ICommandHandler<
  DeleteMyQuestionCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(QUESTION_REPOSITORY) private readonly questions: QuestionRepository) {}

  async execute(cmd: DeleteMyQuestionCommand): Promise<Result<void, DomainError>> {
    const question = await this.questions.findById(cmd.questionId);
    if (question === null || !question.askedBy(cmd.customerId)) return notFound();
    if (question.version !== cmd.expectedVersion) return versionMismatch(question.version);
    return saveOrConflict(() => this.questions.delete(question, cmd.expectedVersion), question.version);
  }
}

export class AnswerAsBuyerCommand {
  constructor(
    readonly customerId: string,
    readonly questionId: string,
    readonly body: string,
  ) {}
}

const ANSWER_ATTEMPTS = 3;

/**
 * Responde un comprador verificado (recibió el producto): queda pendiente de moderación. Si la
 * pregunta cambia mientras tanto se vuelve a intentar: el cliente no tiene versión que mandar.
 */
@CommandHandler(AnswerAsBuyerCommand)
export class AnswerAsBuyerHandler implements ICommandHandler<
  AnswerAsBuyerCommand,
  Result<{ id: string; status: 'pending' }, DomainError>
> {
  constructor(
    @Inject(QUESTION_REPOSITORY) private readonly questions: QuestionRepository,
    @Inject(PURCHASE_LEDGER) private readonly purchases: PurchaseLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: AnswerAsBuyerCommand): Promise<Result<{ id: string; status: 'pending' }, DomainError>> {
    const author = await this.purchases.author(cmd.customerId);
    if (author === null) return err(DomainError.notFound('customers.not_found', 'No encontramos tu cuenta'));
    const answerId = this.ids.next();
    for (let attempt = 1; ; attempt++) {
      const question = await this.questions.findById(cmd.questionId);
      if (question === null || !question.isPublic) return notFound();
      if ((await this.purchases.deliveredLine(cmd.customerId, question.snapshot().productId)) === null) {
        return err(
          DomainError.businessRule(
            'questions.not_verified_purchase',
            'Solo responden quienes compraron y recibieron el producto',
          ),
        );
      }
      const version = question.version;
      const answered = question.answerAsBuyer(
        answerId,
        cmd.customerId,
        displayNameOf(author.firstName, author.lastName),
        cmd.body,
        this.clock.now(),
      );
      if (!answered.ok) return answered;
      try {
        await this.questions.save(question, version);
        return ok({ id: answerId, status: 'pending' });
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError) || attempt >= ANSWER_ATTEMPTS) throw error;
      }
    }
  }
}

// ─── Backoffice ──────────────────────────────────────────────────────────────

export class ListBackofficeQuestionsQuery {
  constructor(readonly filter: BackofficeQuestionFilter) {}
}

@QueryHandler(ListBackofficeQuestionsQuery)
export class ListBackofficeQuestionsHandler implements IQueryHandler<
  ListBackofficeQuestionsQuery,
  { items: BackofficeQuestionSummary[]; total: number }
> {
  constructor(@Inject(QUESTION_QUERIES) private readonly queries: QuestionQueries) {}

  async execute(
    query: ListBackofficeQuestionsQuery,
  ): Promise<{ items: BackofficeQuestionSummary[]; total: number }> {
    return this.queries.backofficeList(query.filter);
  }
}

export class GetBackofficeQuestionQuery {
  constructor(readonly questionId: string) {}
}

@QueryHandler(GetBackofficeQuestionQuery)
export class GetBackofficeQuestionHandler implements IQueryHandler<
  GetBackofficeQuestionQuery,
  Result<BackofficeQuestionDetail, DomainError>
> {
  constructor(@Inject(QUESTION_QUERIES) private readonly queries: QuestionQueries) {}

  async execute(query: GetBackofficeQuestionQuery): Promise<Result<BackofficeQuestionDetail, DomainError>> {
    const detail = await this.queries.backofficeDetail(query.questionId);
    return detail === null ? notFound() : ok(detail);
  }
}

export type QuestionDecision =
  | { readonly approve: true }
  | { readonly approve: false; readonly code: RejectionCode; readonly note: string | null };

/** Qué hace el personal sobre una pregunta (con la versión que vio). */
export type QuestionAction =
  | { readonly kind: 'moderate'; readonly decision: QuestionDecision }
  | { readonly kind: 'answer'; readonly body: string }
  | { readonly kind: 'moderate_answer'; readonly answerId: string; readonly decision: QuestionDecision }
  | { readonly kind: 'remove_answer'; readonly answerId: string };

export class ManageQuestionCommand {
  constructor(
    readonly questionId: string,
    readonly staffId: string,
    readonly expectedVersion: number,
    readonly action: QuestionAction,
  ) {}
}

/**
 * Moderación y respuesta de la tienda: publicar o rechazar la pregunta, responderla (publica la
 * respuesta y, si hacía falta, la pregunta), moderar las respuestas de compradores o quitar una.
 * Cada respuesta que queda publicada se avisa a quien preguntó.
 */
@CommandHandler(ManageQuestionCommand)
export class ManageQuestionHandler implements ICommandHandler<
  ManageQuestionCommand,
  Result<BackofficeQuestionDetail, DomainError>
> {
  constructor(
    @Inject(QUESTION_REPOSITORY) private readonly questions: QuestionRepository,
    @Inject(QUESTION_QUERIES) private readonly queries: QuestionQueries,
    private readonly notifications: QuestionAnswerNotifications,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ManageQuestionCommand): Promise<Result<BackofficeQuestionDetail, DomainError>> {
    const question = await this.questions.findById(cmd.questionId);
    if (question === null) return notFound();
    if (question.version !== cmd.expectedVersion) return versionMismatch(question.version);
    const changed = this.apply(question, cmd);
    if (!changed.ok) return changed;
    const published = [...question.newlyPublished];
    const saved = await saveOrConflict(
      () => this.questions.save(question, cmd.expectedVersion),
      cmd.expectedVersion,
    );
    if (!saved.ok) return saved;
    await this.notifications.answered(question, published);
    const detail = await this.queries.backofficeDetail(cmd.questionId);
    return detail === null ? notFound() : ok(detail);
  }

  private apply(question: ProductQuestion, cmd: ManageQuestionCommand): Result<void, DomainError> {
    const now = this.clock.now();
    const action = cmd.action;
    switch (action.kind) {
      case 'moderate':
        return action.decision.approve
          ? question.approve(cmd.staffId, now)
          : question.reject(cmd.staffId, action.decision.code, action.decision.note, now);
      case 'answer':
        return question.answerAsStore(this.ids.next(), cmd.staffId, action.body, now);
      case 'moderate_answer':
        return action.decision.approve
          ? question.approveAnswer(action.answerId, cmd.staffId, now)
          : question.rejectAnswer(
              action.answerId,
              cmd.staffId,
              action.decision.code,
              action.decision.note,
              now,
            );
      case 'remove_answer':
        return question.removeAnswer(action.answerId);
    }
  }
}

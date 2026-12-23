import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

import { type ModerationFlag, screenText } from './moderation';
import { REJECTION_CODES, type RejectionCode, rejectionLabel, REVIEW_LIMITS } from './review';

/**
 * Preguntas y respuestas de producto (doc 07 §2). Pregunta un cliente con cuenta; responde la
 * tienda (publicada al darla) y, si quieren, los compradores verificados (moderadas). Las preguntas
 * se moderan como las reseñas: los filtros automáticos marcan, el personal decide.
 */
export type QuestionStatus = 'pending' | 'approved' | 'rejected';
export const QUESTION_STATUSES: readonly QuestionStatus[] = ['pending', 'approved', 'rejected'];

export const QUESTION_LIMITS = {
  bodyMin: 10,
  body: 500,
  answerMin: 2,
  answer: 2_000,
  /** Respuestas por pregunta (la tienda y compradores). */
  answers: 20,
} as const;

/** Nombre visible de las respuestas del personal (el front muestra el de la tienda). */
export const STORE_ANSWER_NAME = 'Tienda';

export interface Rejection {
  readonly code: RejectionCode;
  readonly reason: string;
}

export interface AnswerProps {
  readonly id: string;
  readonly author: { readonly type: 'staff' | 'customer'; readonly id: string };
  readonly displayName: string;
  readonly body: string;
  readonly isVerifiedBuyer: boolean;
  readonly status: QuestionStatus;
  readonly flags: readonly ModerationFlag[];
  readonly rejection: Rejection | null;
  readonly moderatedAt: Date | null;
  readonly moderatedByStaffId: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
}

export interface QuestionProps {
  readonly id: string;
  readonly productId: string;
  /** null si la cuenta ya no existe (la pregunta queda). */
  readonly customerId: string | null;
  readonly displayName: string;
  readonly body: string;
  readonly status: QuestionStatus;
  readonly flags: readonly ModerationFlag[];
  readonly rejection: Rejection | null;
  readonly moderatedAt: Date | null;
  readonly moderatedByStaffId: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
  readonly answers: readonly AnswerProps[];
}

const clean = (text: string | null | undefined): string => (text ?? '').trim().replace(/[ \t]+/g, ' ');

function textOf(body: string, min: number, max: number, code: string, message: string) {
  const text = (body ?? '').trim();
  return text.length < min || text.length > max ? err(DomainError.validation(code, message)) : ok(text);
}

/** Motivo de la guía de contenido, igual que en las reseñas («other» exige una nota). */
export function rejectionOf(code: RejectionCode, note: string | null): Result<Rejection, DomainError> {
  const text = clean(note);
  if (
    !(REJECTION_CODES as readonly string[]).includes(code) ||
    (code === 'other' && text.length < 3) ||
    text.length > REVIEW_LIMITS.rejectionNote
  ) {
    return err(
      DomainError.validation(
        'questions.invalid_rejection',
        'Elige un motivo de la guía de contenido (con «otro», explica cuál; hasta 250 caracteres)',
      ),
    );
  }
  return ok({ code, reason: text.length > 0 ? text : rejectionLabel(code) });
}

const answerNotFound = () =>
  err(DomainError.notFound('questions.answer_not_found', 'No encontramos esa respuesta'));

export interface NewQuestion {
  readonly id: string;
  readonly productId: string;
  readonly customerId: string;
  readonly displayName: string;
  readonly body: string;
  readonly now: Date;
}

export class ProductQuestion extends AggregateRoot<string> {
  /** Respuestas publicadas en esta operación: se avisa a quien preguntó. */
  private published: string[] = [];

  private constructor(private props: QuestionProps) {
    super(props.id);
  }

  static restore(props: QuestionProps): ProductQuestion {
    return new ProductQuestion(props);
  }

  static ask(input: NewQuestion): Result<ProductQuestion, DomainError> {
    const body = textOf(
      input.body,
      QUESTION_LIMITS.bodyMin,
      QUESTION_LIMITS.body,
      'questions.invalid_question',
      `La pregunta admite de ${QUESTION_LIMITS.bodyMin} a ${QUESTION_LIMITS.body} caracteres`,
    );
    if (!body.ok) return body;
    return ok(
      new ProductQuestion({
        id: input.id,
        productId: input.productId,
        customerId: input.customerId,
        displayName: input.displayName,
        body: body.value,
        status: 'pending',
        flags: screenText(body.value),
        rejection: null,
        moderatedAt: null,
        moderatedByStaffId: null,
        publishedAt: null,
        createdAt: input.now,
        version: 0,
        answers: [],
      }),
    );
  }

  get status(): QuestionStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get isPublic(): boolean {
    return this.props.status === 'approved';
  }
  /** Respuestas que se ven en la tienda. */
  get answersCount(): number {
    return this.props.answers.filter((answer) => answer.status === 'approved').length;
  }
  /** Ids de las respuestas que esta operación publicó. */
  get newlyPublished(): readonly string[] {
    return this.published;
  }

  snapshot(): QuestionProps {
    return this.props;
  }

  persistedAs(version: number): void {
    this.props = { ...this.props, version };
    this.published = [];
  }

  askedBy(customerId: string): boolean {
    return this.props.customerId === customerId;
  }

  approve(staffId: string, now: Date): Result<void, DomainError> {
    if (this.props.status === 'approved') {
      return err(DomainError.conflict('questions.already_approved', 'La pregunta ya está publicada'));
    }
    this.props = {
      ...this.props,
      status: 'approved',
      rejection: null,
      publishedAt: now,
      moderatedAt: now,
      moderatedByStaffId: staffId,
    };
    return ok(undefined);
  }

  reject(staffId: string, code: RejectionCode, note: string | null, now: Date): Result<void, DomainError> {
    if (this.props.status === 'rejected') {
      return err(DomainError.conflict('questions.already_rejected', 'La pregunta ya está rechazada'));
    }
    const rejection = rejectionOf(code, note);
    if (!rejection.ok) return rejection;
    this.props = {
      ...this.props,
      status: 'rejected',
      rejection: rejection.value,
      publishedAt: null,
      moderatedAt: now,
      moderatedByStaffId: staffId,
    };
    return ok(undefined);
  }

  /**
   * Responde la tienda: la respuesta se publica al darla y, si la pregunta esperaba moderación, la
   * publica también (quien responde la leyó).
   */
  answerAsStore(answerId: string, staffId: string, body: string, now: Date): Result<void, DomainError> {
    if (this.props.status === 'rejected') {
      return err(DomainError.conflict('questions.rejected', 'No se responde una pregunta rechazada'));
    }
    const text = this.answerText(body);
    if (!text.ok) return text;
    if (this.props.status === 'pending') {
      const approved = this.approve(staffId, now);
      if (!approved.ok) return approved;
    }
    this.addAnswer({
      id: answerId,
      author: { type: 'staff', id: staffId },
      displayName: STORE_ANSWER_NAME,
      body: text.value,
      isVerifiedBuyer: false,
      status: 'approved',
      flags: [],
      rejection: null,
      moderatedAt: now,
      moderatedByStaffId: staffId,
      publishedAt: now,
      createdAt: now,
    });
    this.published.push(answerId);
    return ok(undefined);
  }

  /** Responde un comprador verificado: una respuesta por persona, moderada antes de verse. */
  answerAsBuyer(
    answerId: string,
    customerId: string,
    displayName: string,
    body: string,
    now: Date,
  ): Result<void, DomainError> {
    if (this.askedBy(customerId)) {
      return err(
        DomainError.businessRule('questions.own_question', 'No puedes responder tu propia pregunta'),
      );
    }
    if (
      this.props.answers.some(
        (answer) => answer.author.type === 'customer' && answer.author.id === customerId,
      )
    ) {
      return err(DomainError.conflict('questions.already_answered', 'Ya respondiste esta pregunta'));
    }
    const text = this.answerText(body);
    if (!text.ok) return text;
    this.addAnswer({
      id: answerId,
      author: { type: 'customer', id: customerId },
      displayName,
      body: text.value,
      isVerifiedBuyer: true,
      status: 'pending',
      flags: screenText(text.value),
      rejection: null,
      moderatedAt: null,
      moderatedByStaffId: null,
      publishedAt: null,
      createdAt: now,
    });
    return ok(undefined);
  }

  approveAnswer(answerId: string, staffId: string, now: Date): Result<void, DomainError> {
    const answer = this.props.answers.find((candidate) => candidate.id === answerId);
    if (answer === undefined) return answerNotFound();
    if (answer.status === 'approved') {
      return err(DomainError.conflict('questions.answer_already_approved', 'La respuesta ya está publicada'));
    }
    if (this.props.status !== 'approved') {
      return err(DomainError.conflict('questions.not_published', 'Primero publica la pregunta'));
    }
    this.replaceAnswer({
      ...answer,
      status: 'approved',
      rejection: null,
      publishedAt: now,
      moderatedAt: now,
      moderatedByStaffId: staffId,
    });
    this.published.push(answerId);
    return ok(undefined);
  }

  rejectAnswer(
    answerId: string,
    staffId: string,
    code: RejectionCode,
    note: string | null,
    now: Date,
  ): Result<void, DomainError> {
    const answer = this.props.answers.find((candidate) => candidate.id === answerId);
    if (answer === undefined) return answerNotFound();
    if (answer.author.type === 'staff') {
      return err(
        DomainError.businessRule(
          'questions.store_answer',
          'La respuesta de la tienda se quita, no se rechaza',
        ),
      );
    }
    if (answer.status === 'rejected') {
      return err(DomainError.conflict('questions.answer_already_rejected', 'La respuesta ya está rechazada'));
    }
    const rejection = rejectionOf(code, note);
    if (!rejection.ok) return rejection;
    this.replaceAnswer({
      ...answer,
      status: 'rejected',
      rejection: rejection.value,
      publishedAt: null,
      moderatedAt: now,
      moderatedByStaffId: staffId,
    });
    return ok(undefined);
  }

  removeAnswer(answerId: string): Result<void, DomainError> {
    if (!this.props.answers.some((answer) => answer.id === answerId)) return answerNotFound();
    this.props = { ...this.props, answers: this.props.answers.filter((answer) => answer.id !== answerId) };
    return ok(undefined);
  }

  private answerText(body: string): Result<string, DomainError> {
    if (this.props.answers.length >= QUESTION_LIMITS.answers) {
      return err(
        DomainError.businessRule('questions.too_many_answers', 'Esta pregunta ya tiene muchas respuestas'),
      );
    }
    return textOf(
      body,
      QUESTION_LIMITS.answerMin,
      QUESTION_LIMITS.answer,
      'questions.invalid_answer',
      `La respuesta admite de ${QUESTION_LIMITS.answerMin} a ${QUESTION_LIMITS.answer} caracteres`,
    );
  }

  private addAnswer(answer: AnswerProps): void {
    this.props = { ...this.props, answers: [...this.props.answers, answer] };
  }

  private replaceAnswer(answer: AnswerProps): void {
    this.props = {
      ...this.props,
      answers: this.props.answers.map((candidate) => (candidate.id === answer.id ? answer : candidate)),
    };
  }
}

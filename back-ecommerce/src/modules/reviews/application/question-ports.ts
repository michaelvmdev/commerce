import { type ProductQuestion, type QuestionStatus } from '../domain/question';

export interface QuestionRepository {
  findById(id: string): Promise<ProductQuestion | null>;
  create(question: ProductQuestion): Promise<void>;
  /**
   * Guarda la pregunta y sus respuestas con concurrencia optimista (`ConcurrencyConflictError`) y
   * actualiza `answers_count` con las publicadas.
   */
  save(question: ProductQuestion, expectedVersion: number): Promise<void>;
  delete(question: ProductQuestion, expectedVersion: number): Promise<void>;
}

export interface PublicAnswerView {
  readonly id: string;
  readonly displayName: string;
  readonly body: string;
  /** Respuesta del personal de la tienda. */
  readonly isStore: boolean;
  readonly isVerifiedBuyer: boolean;
  readonly publishedAt: Date;
}

export interface PublicQuestionView {
  readonly id: string;
  readonly displayName: string;
  readonly body: string;
  readonly publishedAt: Date;
  /** Primero la de la tienda, después las de compradores por fecha. */
  readonly answers: readonly PublicAnswerView[];
}

export const PUBLIC_QUESTION_SORTS = ['recent', 'answered'] as const;
export type PublicQuestionSort = (typeof PUBLIC_QUESTION_SORTS)[number];

export interface CustomerQuestionView {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly productSlug: string;
  readonly body: string;
  readonly status: QuestionStatus;
  readonly rejectionReason: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
  /** Solo las publicadas. */
  readonly answers: readonly PublicAnswerView[];
}

export interface BackofficeQuestionFilter {
  readonly status: QuestionStatus | null;
  readonly productId: string | null;
  /** Publicadas sin respuesta publicada. */
  readonly unanswered: boolean;
  /** Con respuestas de compradores por moderar. */
  readonly pendingAnswers: boolean;
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface BackofficeQuestionSummary {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly customerEmail: string | null;
  readonly displayName: string;
  readonly body: string;
  readonly status: QuestionStatus;
  readonly flags: readonly string[];
  readonly answersCount: number;
  readonly pendingAnswers: number;
  readonly createdAt: Date;
}

export interface BackofficeAnswerView {
  readonly id: string;
  readonly authorType: 'staff' | 'customer';
  readonly authorId: string;
  readonly displayName: string;
  readonly body: string;
  readonly isVerifiedBuyer: boolean;
  readonly status: QuestionStatus;
  readonly flags: readonly string[];
  readonly rejectionReason: string | null;
  readonly moderatedAt: Date | null;
  readonly moderatedByStaffId: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
}

export interface BackofficeQuestionDetail {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly productSlug: string;
  readonly customerId: string | null;
  readonly customerEmail: string | null;
  readonly displayName: string;
  readonly body: string;
  readonly status: QuestionStatus;
  readonly flags: readonly string[];
  readonly rejectionReason: string | null;
  readonly moderatedAt: Date | null;
  readonly moderatedByStaffId: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
  readonly answers: readonly BackofficeAnswerView[];
}

/** A quién avisar de una respuesta: quien preguntó, si su cuenta sigue activa. */
export interface QuestionContact {
  readonly email: string;
  readonly firstName: string | null;
  readonly productTitle: string;
  readonly productSlug: string;
}

export interface QuestionQueries {
  publicQuestions(filter: {
    readonly productId: string;
    readonly sort: PublicQuestionSort;
    readonly page: number;
    readonly pageSize: number;
  }): Promise<{ items: PublicQuestionView[]; total: number }>;
  forCustomer(customerId: string): Promise<CustomerQuestionView[]>;
  backofficeList(
    filter: BackofficeQuestionFilter,
  ): Promise<{ items: BackofficeQuestionSummary[]; total: number }>;
  backofficeDetail(questionId: string): Promise<BackofficeQuestionDetail | null>;
  contact(questionId: string): Promise<QuestionContact | null>;
}

export const QUESTION_REPOSITORY = Symbol('QuestionRepository');
export const QUESTION_QUERIES = Symbol('QuestionQueries');

import {
  type FeedbackTheme,
  type FollowUp,
  type FollowUpStatus,
  type InvitationState,
  type NpsCategory,
  type ResponseRecord,
} from '../domain/survey-response';
import { type Survey, type SurveyProps, type SurveyType } from '../domain/survey';

export interface SurveyRepository {
  list(): Promise<Survey[]>;
  findByCode(code: string): Promise<Survey | null>;
  /** false si el código ya existe. */
  create(survey: Survey): Promise<boolean>;
  /** Concurrencia optimista (`ConcurrencyConflictError`). */
  save(survey: Survey, expectedVersion: number): Promise<void>;
}

/** Un pedido entregado a quien se puede invitar. */
export interface InvitationCandidate {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly customerId: string | null;
  /** En minúsculas: la cuenta o, si fue invitado, el del pedido. */
  readonly email: string;
  readonly firstName: string | null;
}

export interface NewInvitation {
  readonly id: string;
  readonly surveyId: string;
  readonly customerId: string | null;
  readonly email: string;
  readonly contextType: 'order';
  readonly contextId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

export interface InvitationStore {
  /**
   * Pedidos que terminaron de entregarse en `[deliveredFrom, deliveredTo]`, sin invitación a ninguna
   * encuesta, de clientes activos o invitados, sin un reclamo abierto con ese correo, sin baja de
   * encuestas y sin otra invitación del mismo tipo de encuesta en los últimos `frequencyDays`.
   */
  candidates(
    survey: { readonly id: string; readonly type: SurveyType; readonly frequencyDays: number | null },
    deliveredFrom: Date,
    deliveredTo: Date,
    now: Date,
    limit: number,
  ): Promise<InvitationCandidate[]>;
  /** false si ya hay una invitación de esa encuesta para ese pedido. */
  create(invitation: NewInvitation): Promise<boolean>;
  recordSend(
    invitationId: string,
    status: 'sent' | 'duplicate' | 'suppressed' | 'failed',
    notificationLogId: string | null,
    sentAt: Date | null,
  ): Promise<void>;
}

export interface TokenInvitation {
  readonly invitation: InvitationState;
  readonly survey: SurveyProps;
}

export interface ResponseStore {
  byTokenHash(tokenHash: string): Promise<TokenInvitation | null>;
  /**
   * Guarda la respuesta, marca la invitación respondida y abre el seguimiento si hace falta, en una
   * transacción. false si otra petición la respondió antes.
   */
  record(response: ResponseRecord, followUpId: string | null): Promise<boolean>;
  /** false si la respuesta no existe. */
  setThemes(responseId: string, themes: readonly FeedbackTheme[]): Promise<boolean>;
}

export interface FollowUpRepository {
  findById(id: string): Promise<FollowUp | null>;
  save(followUp: FollowUp, expectedVersion: number): Promise<void>;
}

export interface SurveyTokens {
  issue(): { readonly token: string; readonly hash: string };
  hash(token: string): string;
}

// ─── Consultas del backoffice ────────────────────────────────────────────────

export interface ResponseFilter {
  readonly surveyCode: string | null;
  readonly category: NpsCategory | null;
  /** Solo las que piden contacto (detractores e insatisfechos). */
  readonly needsFollowUp: boolean;
  readonly withComment: boolean;
  readonly theme: FeedbackTheme | null;
  readonly from: Date | null;
  readonly to: Date | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface ResponseSummary {
  readonly id: string;
  readonly surveyCode: string;
  readonly surveyType: SurveyType;
  readonly score: number;
  readonly npsCategory: NpsCategory | null;
  readonly comment: string | null;
  readonly themes: readonly string[];
  readonly email: string;
  readonly customerId: string | null;
  readonly orderNumber: number | null;
  readonly followUpStatus: FollowUpStatus | null;
  readonly respondedAt: Date;
}

export interface FollowUpView {
  readonly id: string;
  readonly status: FollowUpStatus;
  readonly assignedToStaffId: string | null;
  readonly note: string | null;
  readonly dueAt: Date | null;
  readonly overdue: boolean;
  readonly resolvedAt: Date | null;
  readonly resolvedByStaffId: string | null;
  readonly version: number;
}

export interface ResponseDetail extends ResponseSummary {
  readonly surveyName: string;
  readonly question: string;
  readonly commentQuestion: string | null;
  readonly customerName: string | null;
  readonly orderId: string | null;
  readonly followUp: FollowUpView | null;
}

export interface FollowUpFilter {
  readonly status: FollowUpStatus | null;
  readonly overdue: boolean;
  readonly assignedToStaffId: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface FollowUpSummary extends FollowUpView {
  readonly responseId: string;
  readonly surveyCode: string;
  readonly score: number;
  readonly comment: string | null;
  readonly email: string;
  readonly orderNumber: number | null;
  readonly respondedAt: Date;
}

export interface FeedbackQueries {
  responses(filter: ResponseFilter): Promise<{ items: ResponseSummary[]; total: number }>;
  response(responseId: string, now: Date): Promise<ResponseDetail | null>;
  followUps(filter: FollowUpFilter, now: Date): Promise<{ items: FollowUpSummary[]; total: number }>;
  /** Respuestas por mes de Lima (`2027-01`) y puntaje. */
  scoreCounts(
    surveyId: string,
    from: Date,
    to: Date,
  ): Promise<{ month: string; score: number; count: number }[]>;
  invitationsSent(surveyId: string, from: Date, to: Date): Promise<number>;
  themeCounts(surveyId: string, from: Date, to: Date): Promise<{ theme: string; count: number }[]>;
}

export interface FeedbackSettings {
  readonly storefrontUrl: string;
}

export const SURVEY_REPOSITORY = Symbol('SurveyRepository');
export const INVITATION_STORE = Symbol('InvitationStore');
export const RESPONSE_STORE = Symbol('ResponseStore');
export const FOLLOW_UP_REPOSITORY = Symbol('FollowUpRepository');
export const SURVEY_TOKENS = Symbol('SurveyTokens');
export const FEEDBACK_QUERIES = Symbol('FeedbackQueries');
export const FEEDBACK_SETTINGS = Symbol('FeedbackSettings');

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

import { formatLimaDate } from '../../../shared/application/formatting';
import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { scoreOf, type SurveyScore } from '../domain/metrics';
import {
  SCALES,
  Survey,
  type SurveyDefinition,
  SURVEY_LIMITS,
  type SurveyProps,
  type SurveyType,
} from '../domain/survey';
import { answerInvitation, type FeedbackTheme, type NpsCategory, themesOf } from '../domain/survey-response';
import {
  FEEDBACK_QUERIES,
  FEEDBACK_SETTINGS,
  type FeedbackQueries,
  type FeedbackSettings,
  FOLLOW_UP_REPOSITORY,
  type FollowUpFilter,
  type FollowUpRepository,
  type FollowUpSummary,
  INVITATION_STORE,
  type InvitationStore,
  RESPONSE_STORE,
  type ResponseDetail,
  type ResponseFilter,
  type ResponseStore,
  type ResponseSummary,
  SURVEY_REPOSITORY,
  SURVEY_TOKENS,
  type SurveyRepository,
  type SurveyTokens,
} from './ports';

const DAY = 86_400_000;

const surveyNotFound = () =>
  err(DomainError.notFound('feedback.survey_not_found', 'No encontramos esa encuesta'));
const invitationNotFound = () =>
  err(DomainError.notFound('feedback.invitation_not_found', 'El enlace de la encuesta no es válido'));
const versionMismatch = (code: string, currentVersion: number) =>
  err(DomainError.conflict(code, 'Cambió mientras lo revisabas; recarga', { currentVersion }));

// ─── Invitaciones (Vercel Cron) ──────────────────────────────────────────────

/** Invitaciones por corrida, entre todas las encuestas activas. */
export const INVITATION_BATCH = 100;

export interface SendSurveyInvitationsResult {
  readonly surveys: number;
  readonly candidates: number;
  readonly sent: number;
  /** Ya enviado, dirección suprimida o plantilla desactivada. */
  readonly skipped: number;
  readonly failed: number;
}

export class SendSurveyInvitationsCommand {}

/**
 * Vercel Cron diario (doc 07 §4.2–§4.3): por cada encuesta activa con disparador de entrega
 * (`order.delivered+Nd`), invita a los pedidos que terminaron de entregarse hace N días (y no más de
 * N + 14). Nunca dos encuestas para el mismo pedido ni dos invitaciones al mismo correo en una
 * corrida; respeta la frecuencia por tipo y no encuesta con un reclamo abierto. Enlace con token
 * único (en la BD solo su hash) que vence a los 30 días; los números de la escala son enlaces.
 */
@CommandHandler(SendSurveyInvitationsCommand)
export class SendSurveyInvitationsHandler implements ICommandHandler<
  SendSurveyInvitationsCommand,
  SendSurveyInvitationsResult
> {
  constructor(
    @Inject(SURVEY_REPOSITORY) private readonly surveys: SurveyRepository,
    @Inject(INVITATION_STORE) private readonly invitations: InvitationStore,
    @Inject(SURVEY_TOKENS) private readonly tokens: SurveyTokens,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(FEEDBACK_SETTINGS) private readonly settings: FeedbackSettings,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<SendSurveyInvitationsResult> {
    const now = this.clock.now();
    const active = (await this.surveys.list())
      .map((survey) => survey.snapshot())
      .filter((survey) => survey.isActive)
      .sort((a, b) => a.delayDays - b.delayDays || a.code.localeCompare(b.code));
    const base = this.settings.storefrontUrl.replace(/\/+$/, '');
    const emails = new Set<string>();
    const orders = new Set<string>();
    let remaining = INVITATION_BATCH;
    let candidates = 0;
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const survey of active) {
      if (remaining <= 0) break;
      const found = await this.invitations.candidates(
        survey,
        new Date(now.getTime() - (survey.delayDays + SURVEY_LIMITS.windowDays) * DAY),
        new Date(now.getTime() - survey.delayDays * DAY),
        now,
        remaining,
      );
      for (const candidate of found) {
        if (emails.has(candidate.email) || orders.has(candidate.orderId)) continue;
        emails.add(candidate.email);
        orders.add(candidate.orderId);
        candidates += 1;
        remaining -= 1;
        const { token, hash } = this.tokens.issue();
        const invitationId = this.ids.next();
        const expiresAt = new Date(now.getTime() + SURVEY_LIMITS.invitationDays * DAY);
        const created = await this.invitations.create({
          id: invitationId,
          surveyId: survey.id,
          customerId: candidate.customerId,
          email: candidate.email,
          contextType: 'order',
          contextId: candidate.orderId,
          tokenHash: hash,
          expiresAt,
          createdAt: now,
        });
        if (!created) {
          skipped += 1;
          continue;
        }
        const surveyUrl = `${base}/encuesta?token=${token}`;
        const scale = SCALES[survey.type];
        const outcome = await this.notifier.notify({
          template: 'nps_survey',
          to: candidate.email,
          customerId: candidate.customerId,
          idempotencyKey: `survey_invitation:${invitationId}`,
          source: { type: 'survey_invitation', id: invitationId },
          variables: {
            customerName: candidate.firstName ?? 'cliente',
            orderNumber: `#${candidate.orderNumber}`,
            surveyName: survey.name,
            question: survey.question,
            minLabel:
              survey.type === 'nps'
                ? 'Nada probable'
                : survey.type === 'ces'
                  ? 'Muy difícil'
                  : 'Nada satisfecho',
            maxLabel:
              survey.type === 'nps' ? 'Muy probable' : survey.type === 'ces' ? 'Muy fácil' : 'Muy satisfecho',
            scores: Array.from({ length: scale.max - scale.min + 1 }, (_, i) => ({
              value: String(scale.min + i),
              url: `${surveyUrl}&puntaje=${scale.min + i}`,
            })),
            surveyUrl,
            expiresOn: formatLimaDate(expiresAt),
          },
        });
        await this.invitations.recordSend(
          invitationId,
          outcome.status,
          outcome.logId,
          outcome.status === 'sent' ? now : null,
        );
        if (outcome.status === 'sent') sent += 1;
        else if (outcome.status === 'failed') failed += 1;
        else skipped += 1;
        if (remaining <= 0) break;
      }
    }
    return { surveys: active.length, candidates, sent, skipped, failed };
  }
}

// ─── Tienda: responder con el enlace ─────────────────────────────────────────

export interface PublicSurveyView {
  readonly type: SurveyType;
  readonly name: string;
  readonly question: string;
  readonly commentQuestion: string | null;
  readonly scale: { readonly min: number; readonly max: number };
  readonly status: 'open' | 'answered' | 'expired';
  readonly expiresAt: Date;
}

export class GetSurveyByTokenQuery {
  constructor(readonly token: string) {}
}

@QueryHandler(GetSurveyByTokenQuery)
export class GetSurveyByTokenHandler implements IQueryHandler<
  GetSurveyByTokenQuery,
  Result<PublicSurveyView, DomainError>
> {
  constructor(
    @Inject(RESPONSE_STORE) private readonly responses: ResponseStore,
    @Inject(SURVEY_TOKENS) private readonly tokens: SurveyTokens,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetSurveyByTokenQuery): Promise<Result<PublicSurveyView, DomainError>> {
    const found = await this.responses.byTokenHash(this.tokens.hash(query.token));
    if (found === null) return invitationNotFound();
    const { invitation, survey } = found;
    const status =
      invitation.respondedAt !== null
        ? 'answered'
        : invitation.expiresAt.getTime() <= this.clock.now().getTime()
          ? 'expired'
          : 'open';
    return ok({
      type: survey.type,
      name: survey.name,
      question: survey.question,
      commentQuestion: survey.commentQuestion,
      scale: { min: SCALES[survey.type].min, max: SCALES[survey.type].max },
      status,
      expiresAt: invitation.expiresAt,
    });
  }
}

export interface SurveyAnswerResult {
  readonly npsCategory: NpsCategory | null;
  /** Lo que el front sugiere después: dejar una reseña (promotores con cuenta) o nada. */
  readonly nextStep: 'review' | 'none';
}

export class AnswerSurveyCommand {
  constructor(
    readonly token: string,
    readonly score: number,
    readonly comment: string | null,
  ) {}
}

/**
 * Respuesta en un paso (doc 07 §4.3): el número elegido en el correo llega preseleccionado y el
 * cliente puede sumar el comentario. Una sola vez; un detractor (o un CSAT/CES bajo) abre el
 * seguimiento con plazo de 48 h.
 */
@CommandHandler(AnswerSurveyCommand)
export class AnswerSurveyHandler implements ICommandHandler<
  AnswerSurveyCommand,
  Result<SurveyAnswerResult, DomainError>
> {
  constructor(
    @Inject(RESPONSE_STORE) private readonly responses: ResponseStore,
    @Inject(SURVEY_TOKENS) private readonly tokens: SurveyTokens,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: AnswerSurveyCommand): Promise<Result<SurveyAnswerResult, DomainError>> {
    const found = await this.responses.byTokenHash(this.tokens.hash(cmd.token));
    if (found === null) return invitationNotFound();
    const answered = answerInvitation(
      found.invitation,
      found.survey.type,
      { score: cmd.score, comment: cmd.comment },
      this.ids.next(),
      this.clock.now(),
    );
    if (!answered.ok) return answered;
    const response = answered.value;
    const recorded = await this.responses.record(
      response,
      response.followUpDueAt === null ? null : this.ids.next(),
    );
    if (!recorded) {
      return err(
        DomainError.conflict('feedback.already_answered', 'Ya respondiste esta encuesta. ¡Gracias!'),
      );
    }
    const delighted =
      found.survey.type === 'nps'
        ? response.npsCategory === 'promoter'
        : response.score === SCALES[found.survey.type].max;
    return ok({
      npsCategory: response.npsCategory,
      nextStep: delighted && response.customerId !== null ? 'review' : 'none',
    });
  }
}

// ─── Backoffice: encuestas y métricas ────────────────────────────────────────

export class ListSurveysQuery {}

@QueryHandler(ListSurveysQuery)
export class ListSurveysHandler implements IQueryHandler<ListSurveysQuery, SurveyProps[]> {
  constructor(@Inject(SURVEY_REPOSITORY) private readonly surveys: SurveyRepository) {}

  async execute(): Promise<SurveyProps[]> {
    return (await this.surveys.list()).map((survey) => survey.snapshot());
  }
}

export class CreateSurveyCommand {
  constructor(
    readonly code: string,
    readonly type: SurveyType,
    readonly definition: SurveyDefinition,
  ) {}
}

@CommandHandler(CreateSurveyCommand)
export class CreateSurveyHandler implements ICommandHandler<
  CreateSurveyCommand,
  Result<SurveyProps, DomainError>
> {
  constructor(
    @Inject(SURVEY_REPOSITORY) private readonly surveys: SurveyRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: CreateSurveyCommand): Promise<Result<SurveyProps, DomainError>> {
    const created = Survey.create(this.ids.next(), cmd.code, cmd.type, cmd.definition);
    if (!created.ok) return created;
    if (!(await this.surveys.create(created.value))) {
      return err(DomainError.conflict('feedback.survey_code_taken', 'Ya hay una encuesta con ese código'));
    }
    return ok(created.value.snapshot());
  }
}

export class UpdateSurveyCommand {
  constructor(
    readonly code: string,
    readonly expectedVersion: number,
    readonly definition: SurveyDefinition,
    readonly isActive: boolean,
  ) {}
}

/** Cambia textos, plazos y si está activa (la escala depende del tipo, que no cambia). */
@CommandHandler(UpdateSurveyCommand)
export class UpdateSurveyHandler implements ICommandHandler<
  UpdateSurveyCommand,
  Result<SurveyProps, DomainError>
> {
  constructor(@Inject(SURVEY_REPOSITORY) private readonly surveys: SurveyRepository) {}

  async execute(cmd: UpdateSurveyCommand): Promise<Result<SurveyProps, DomainError>> {
    const survey = await this.surveys.findByCode(cmd.code);
    if (survey === null) return surveyNotFound();
    if (survey.version !== cmd.expectedVersion) {
      return versionMismatch('feedback.survey_version_mismatch', survey.version);
    }
    const changed = survey.update(cmd.definition, cmd.isActive);
    if (!changed.ok) return changed;
    if (changed.value) {
      try {
        await this.surveys.save(survey, cmd.expectedVersion);
      } catch (error) {
        if (error instanceof ConcurrencyConflictError) {
          return versionMismatch('feedback.survey_version_mismatch', cmd.expectedVersion);
        }
        throw error;
      }
    }
    return ok(survey.snapshot());
  }
}

export interface SurveyMetrics {
  readonly code: string;
  readonly type: SurveyType;
  readonly from: Date;
  readonly to: Date;
  /** Invitaciones enviadas en el periodo. */
  readonly invitations: number;
  /** % de respuestas sobre lo enviado (null sin envíos). */
  readonly responseRate: number | null;
  readonly total: SurveyScore;
  readonly months: readonly ({ readonly month: string } & SurveyScore)[];
  readonly themes: readonly { readonly theme: string; readonly count: number }[];
}

export class GetSurveyMetricsQuery {
  constructor(
    readonly code: string,
    readonly from: Date,
    readonly to: Date,
  ) {}
}

/** NPS (o CSAT/CES) del periodo, por mes y por tema, siempre con la cantidad de respuestas. */
@QueryHandler(GetSurveyMetricsQuery)
export class GetSurveyMetricsHandler implements IQueryHandler<
  GetSurveyMetricsQuery,
  Result<SurveyMetrics, DomainError>
> {
  constructor(
    @Inject(SURVEY_REPOSITORY) private readonly surveys: SurveyRepository,
    @Inject(FEEDBACK_QUERIES) private readonly queries: FeedbackQueries,
  ) {}

  async execute(query: GetSurveyMetricsQuery): Promise<Result<SurveyMetrics, DomainError>> {
    if (query.from.getTime() > query.to.getTime()) {
      return err(DomainError.validation('feedback.invalid_period', 'La fecha inicial va antes que la final'));
    }
    const survey = await this.surveys.findByCode(query.code);
    if (survey === null) return surveyNotFound();
    const id = survey.snapshot().id;
    const [rows, invitations, themes] = await Promise.all([
      this.queries.scoreCounts(id, query.from, query.to),
      this.queries.invitationsSent(id, query.from, query.to),
      this.queries.themeCounts(id, query.from, query.to),
    ]);
    const total = new Map<number, number>();
    const byMonth = new Map<string, Map<number, number>>();
    for (const row of rows) {
      total.set(row.score, (total.get(row.score) ?? 0) + row.count);
      const month = byMonth.get(row.month) ?? new Map<number, number>();
      month.set(row.score, (month.get(row.score) ?? 0) + row.count);
      byMonth.set(row.month, month);
    }
    const summary = scoreOf(survey.type, total);
    return ok({
      code: survey.code,
      type: survey.type,
      from: query.from,
      to: query.to,
      invitations,
      responseRate: invitations === 0 ? null : Math.round((summary.responses / invitations) * 1_000) / 10,
      total: summary,
      months: [...byMonth.keys()].sort().map((month) => ({
        month,
        ...scoreOf(survey.type, byMonth.get(month) ?? new Map()),
      })),
      themes,
    });
  }
}

// ─── Backoffice: respuestas y seguimiento ────────────────────────────────────

export class ListResponsesQuery {
  constructor(readonly filter: ResponseFilter) {}
}

@QueryHandler(ListResponsesQuery)
export class ListResponsesHandler implements IQueryHandler<
  ListResponsesQuery,
  { items: ResponseSummary[]; total: number }
> {
  constructor(@Inject(FEEDBACK_QUERIES) private readonly queries: FeedbackQueries) {}

  async execute(query: ListResponsesQuery): Promise<{ items: ResponseSummary[]; total: number }> {
    return this.queries.responses(query.filter);
  }
}

export class GetResponseQuery {
  constructor(readonly responseId: string) {}
}

@QueryHandler(GetResponseQuery)
export class GetResponseHandler implements IQueryHandler<
  GetResponseQuery,
  Result<ResponseDetail, DomainError>
> {
  constructor(
    @Inject(FEEDBACK_QUERIES) private readonly queries: FeedbackQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetResponseQuery): Promise<Result<ResponseDetail, DomainError>> {
    const detail = await this.queries.response(query.responseId, this.clock.now());
    return detail === null
      ? err(DomainError.notFound('feedback.response_not_found', 'No encontramos esa respuesta'))
      : ok(detail);
  }
}

export class SetResponseThemesCommand {
  constructor(
    readonly responseId: string,
    readonly themes: readonly string[],
  ) {}
}

/** Clasifica el comentario por temas (doc 07 §4.4), a mano por ahora. */
@CommandHandler(SetResponseThemesCommand)
export class SetResponseThemesHandler implements ICommandHandler<
  SetResponseThemesCommand,
  Result<{ themes: FeedbackTheme[] }, DomainError>
> {
  constructor(@Inject(RESPONSE_STORE) private readonly responses: ResponseStore) {}

  async execute(cmd: SetResponseThemesCommand): Promise<Result<{ themes: FeedbackTheme[] }, DomainError>> {
    const themes = themesOf(cmd.themes);
    if (!themes.ok) return themes;
    if (!(await this.responses.setThemes(cmd.responseId, themes.value))) {
      return err(DomainError.notFound('feedback.response_not_found', 'No encontramos esa respuesta'));
    }
    return ok({ themes: themes.value });
  }
}

export class ListFollowUpsQuery {
  constructor(readonly filter: FollowUpFilter) {}
}

@QueryHandler(ListFollowUpsQuery)
export class ListFollowUpsHandler implements IQueryHandler<
  ListFollowUpsQuery,
  { items: FollowUpSummary[]; total: number }
> {
  constructor(
    @Inject(FEEDBACK_QUERIES) private readonly queries: FeedbackQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: ListFollowUpsQuery): Promise<{ items: FollowUpSummary[]; total: number }> {
    return this.queries.followUps(query.filter, this.clock.now());
  }
}

export type FollowUpAction =
  | { readonly kind: 'assign'; readonly staffId: string | null }
  | { readonly kind: 'resolve'; readonly note: string };

export class ManageFollowUpCommand {
  constructor(
    readonly followUpId: string,
    readonly staffId: string,
    readonly expectedVersion: number,
    readonly action: FollowUpAction,
  ) {}
}

/** Tomar el caso del detractor o cerrarlo con la acción tomada. */
@CommandHandler(ManageFollowUpCommand)
export class ManageFollowUpHandler implements ICommandHandler<
  ManageFollowUpCommand,
  Result<{ id: string; status: string; version: number }, DomainError>
> {
  constructor(
    @Inject(FOLLOW_UP_REPOSITORY) private readonly followUps: FollowUpRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    cmd: ManageFollowUpCommand,
  ): Promise<Result<{ id: string; status: string; version: number }, DomainError>> {
    const followUp = await this.followUps.findById(cmd.followUpId);
    if (followUp === null) {
      return err(DomainError.notFound('feedback.follow_up_not_found', 'No encontramos ese seguimiento'));
    }
    if (followUp.version !== cmd.expectedVersion) {
      return versionMismatch('feedback.follow_up_version_mismatch', followUp.version);
    }
    const changed =
      cmd.action.kind === 'assign'
        ? followUp.assign(cmd.action.staffId)
        : followUp.resolve(cmd.staffId, cmd.action.note, this.clock.now());
    if (!changed.ok) return changed;
    try {
      await this.followUps.save(followUp, cmd.expectedVersion);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) {
        return versionMismatch('feedback.follow_up_version_mismatch', cmd.expectedVersion);
      }
      throw error;
    }
    const s = followUp.snapshot();
    return ok({ id: s.id, status: s.status, version: s.version });
  }
}

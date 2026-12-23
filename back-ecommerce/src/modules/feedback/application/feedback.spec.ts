import { ConcurrencyConflictError } from '@commerce/kernel';

import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { Survey, type SurveyDefinition, type SurveyType } from '../domain/survey';
import { FollowUp, type FeedbackTheme, type ResponseRecord } from '../domain/survey-response';
import {
  AnswerSurveyCommand,
  AnswerSurveyHandler,
  CreateSurveyCommand,
  CreateSurveyHandler,
  GetResponseHandler,
  GetResponseQuery,
  GetSurveyByTokenHandler,
  GetSurveyByTokenQuery,
  GetSurveyMetricsHandler,
  GetSurveyMetricsQuery,
  INVITATION_BATCH,
  ListFollowUpsHandler,
  ListFollowUpsQuery,
  ListResponsesHandler,
  ListResponsesQuery,
  ListSurveysHandler,
  ManageFollowUpCommand,
  ManageFollowUpHandler,
  SendSurveyInvitationsHandler,
  SetResponseThemesCommand,
  SetResponseThemesHandler,
  UpdateSurveyCommand,
  UpdateSurveyHandler,
} from './feedback-commands';
import {
  type FeedbackQueries,
  type FollowUpRepository,
  type InvitationCandidate,
  type InvitationStore,
  type NewInvitation,
  type ResponseDetail,
  type ResponseStore,
  type SurveyRepository,
  type SurveyTokens,
  type TokenInvitation,
} from './ports';

const NOW = new Date('2027-02-01T15:00:00Z');
const DAY = 86_400_000;
const DEFINITION: SurveyDefinition = {
  name: 'NPS después de la entrega',
  delayDays: 7,
  frequencyDays: 90,
  question: 'Del 0 al 10, ¿qué tan probable es que nos recomiendes?',
  commentQuestion: '¿Cuál es la principal razón de tu puntaje?',
};

function surveyOf(id: string, code: string, type: SurveyType, active: boolean, delayDays = 7): Survey {
  const created = Survey.create(id, code, type, { ...DEFINITION, delayDays });
  if (!created.ok) throw created.error;
  created.value.update({ ...DEFINITION, delayDays }, active);
  return created.value;
}

class FakeSurveys implements SurveyRepository {
  items: Survey[] = [];
  conflictOnSave = false;
  saved = 0;
  async list() {
    return this.items;
  }
  async findByCode(code: string) {
    return this.items.find((s) => s.code === code) ?? null;
  }
  async create(survey: Survey) {
    if (this.items.some((s) => s.code === survey.code)) return false;
    this.items.push(survey);
    return true;
  }
  async save(survey: Survey, expectedVersion: number) {
    if (this.conflictOnSave) throw new ConcurrencyConflictError('Survey', survey.id);
    this.saved += 1;
    survey.persistedAs(expectedVersion + 1);
  }
}

class FakeInvitations implements InvitationStore {
  bySurvey = new Map<string, InvitationCandidate[]>();
  windows: { surveyId: string; from: Date; to: Date; limit: number }[] = [];
  created: NewInvitation[] = [];
  rejectOrder: string | null = null;
  sends: { id: string; status: string; logId: string | null; sentAt: Date | null }[] = [];
  async candidates(
    survey: { id: string },
    from: Date,
    to: Date,
    _now: Date,
    limit: number,
  ): Promise<InvitationCandidate[]> {
    this.windows.push({ surveyId: survey.id, from, to, limit });
    return (this.bySurvey.get(survey.id) ?? []).slice(0, limit);
  }
  async create(invitation: NewInvitation) {
    if (invitation.contextId === this.rejectOrder) return false;
    this.created.push(invitation);
    return true;
  }
  async recordSend(id: string, status: string, logId: string | null, sentAt: Date | null) {
    this.sends.push({ id, status, logId, sentAt });
  }
}

class FakeNotifier implements Notifier {
  requests: NotificationRequest[] = [];
  outcomes: ('sent' | 'duplicate' | 'suppressed' | 'failed')[] = [];
  async notify(request: NotificationRequest) {
    this.requests.push(request);
    const status = this.outcomes.shift() ?? 'sent';
    return { status, logId: status === 'sent' ? `log-${this.requests.length}` : null };
  }
}

class FakeResponses implements ResponseStore {
  byHash = new Map<string, TokenInvitation>();
  recorded: { response: ResponseRecord; followUpId: string | null }[] = [];
  lostRace = false;
  themes = new Map<string, readonly FeedbackTheme[]>();
  async byTokenHash(hash: string) {
    return this.byHash.get(hash) ?? null;
  }
  async record(response: ResponseRecord, followUpId: string | null) {
    if (this.lostRace) return false;
    this.recorded.push({ response, followUpId });
    return true;
  }
  async setThemes(responseId: string, themes: readonly FeedbackTheme[]) {
    if (responseId !== 'r1') return false;
    this.themes.set(responseId, themes);
    return true;
  }
}

class FakeFollowUps implements FollowUpRepository {
  item: FollowUp | null = null;
  conflict = false;
  async findById(id: string) {
    return this.item?.id === id ? this.item : null;
  }
  async save(followUp: FollowUp, expectedVersion: number) {
    if (this.conflict) throw new ConcurrencyConflictError('SurveyFollowUp', followUp.id);
    followUp.persistedAs(expectedVersion + 1);
  }
}

const tokens: SurveyTokens = {
  issue: (() => {
    let n = 0;
    return () => {
      n += 1;
      return { token: `token-${n}`, hash: `hash-${n}` };
    };
  })(),
  hash: (token: string) => `hash:${token}`,
};

function setup() {
  let seq = 0;
  const ids = { next: () => `id-${++seq}` };
  const clock = { now: () => NOW };
  const surveys = new FakeSurveys();
  const invitations = new FakeInvitations();
  const notifier = new FakeNotifier();
  const responses = new FakeResponses();
  const followUps = new FakeFollowUps();
  const queries: FeedbackQueries = {
    responses: jest.fn(async () => ({ items: [], total: 0 })),
    response: jest.fn(async (id: string) => (id === 'r1' ? ({ id: 'r1' } as ResponseDetail) : null)),
    followUps: jest.fn(async () => ({ items: [], total: 0 })),
    scoreCounts: jest.fn(async () => [
      { month: '2027-01', score: 10, count: 3 },
      { month: '2027-01', score: 2, count: 1 },
      { month: '2026-12', score: 9, count: 1 },
    ]),
    invitationsSent: jest.fn(async () => 10),
    themeCounts: jest.fn(async () => [{ theme: 'delivery', count: 2 }]),
  };
  return {
    surveys,
    invitations,
    notifier,
    responses,
    followUps,
    queries,
    send: new SendSurveyInvitationsHandler(
      surveys,
      invitations,
      tokens,
      notifier,
      { storefrontUrl: 'https://tienda.pe/' },
      ids,
      clock,
    ),
    get: new GetSurveyByTokenHandler(responses, tokens, clock),
    answer: new AnswerSurveyHandler(responses, tokens, ids, clock),
    list: new ListSurveysHandler(surveys),
    create: new CreateSurveyHandler(surveys, ids),
    update: new UpdateSurveyHandler(surveys),
    metrics: new GetSurveyMetricsHandler(surveys, queries),
    listResponses: new ListResponsesHandler(queries),
    getResponse: new GetResponseHandler(queries, clock),
    setThemes: new SetResponseThemesHandler(responses),
    listFollowUps: new ListFollowUpsHandler(queries, clock),
    manage: new ManageFollowUpHandler(followUps, clock),
  };
}

const candidate = (
  orderId: string,
  email: string,
  customerId: string | null = 'c1',
): InvitationCandidate => ({
  orderId,
  orderNumber: 10_001,
  customerId,
  email,
  firstName: customerId === null ? null : 'Ana',
});

describe('SendSurveyInvitationsHandler', () => {
  it('invita a las activas por demora, sin repetir correo ni pedido', async () => {
    const t = setup();
    t.surveys.items = [
      surveyOf('s-csat', 'csat_post', 'csat', true, 3),
      surveyOf('s-nps', 'nps_post', 'nps', true, 7),
      surveyOf('s-off', 'ces_off', 'ces', false, 1),
    ];
    t.invitations.bySurvey.set('s-csat', [candidate('o1', 'ana@x.pe'), candidate('o2', 'luis@x.pe', null)]);
    t.invitations.bySurvey.set('s-nps', [
      candidate('o1', 'ana@x.pe'),
      candidate('o3', 'ana@x.pe'),
      candidate('o4', 'rosa@x.pe'),
      candidate('o5', 'eva@x.pe'),
    ]);
    t.invitations.rejectOrder = 'o5';
    t.notifier.outcomes = ['sent', 'failed', 'suppressed'];

    const result = await t.send.execute();

    expect(result).toEqual({ surveys: 2, candidates: 4, sent: 1, skipped: 2, failed: 1 });
    expect(t.invitations.windows.map((w) => [w.surveyId, w.limit])).toEqual([
      ['s-csat', INVITATION_BATCH],
      ['s-nps', INVITATION_BATCH - 2],
    ]);
    expect(t.invitations.windows[0]).toMatchObject({
      from: new Date(NOW.getTime() - 17 * DAY),
      to: new Date(NOW.getTime() - 3 * DAY),
    });
    expect(t.invitations.created.map((i) => [i.surveyId, i.contextId, i.tokenHash])).toEqual([
      ['s-csat', 'o1', 'hash-1'],
      ['s-csat', 'o2', 'hash-2'],
      ['s-nps', 'o4', 'hash-3'],
    ]);
    expect(t.invitations.created[0]?.expiresAt).toEqual(new Date(NOW.getTime() + 30 * DAY));

    const first = t.notifier.requests[0];
    expect(first).toMatchObject({
      template: 'nps_survey',
      to: 'ana@x.pe',
      customerId: 'c1',
      idempotencyKey: `survey_invitation:${t.invitations.created[0]?.id}`,
      variables: {
        customerName: 'Ana',
        orderNumber: '#10001',
        minLabel: 'Nada satisfecho',
        surveyUrl: 'https://tienda.pe/encuesta?token=token-1',
        expiresOn: '03/03/2027',
      },
    });
    expect((first?.variables.scores as { value: string; url: string }[]).map((s) => s.value)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
    expect(t.notifier.requests[1]?.variables.customerName).toBe('cliente');
    expect(t.notifier.requests[2]?.variables).toMatchObject({
      minLabel: 'Nada probable',
      maxLabel: 'Muy probable',
    });
    expect(t.invitations.sends).toEqual([
      { id: t.invitations.created[0]?.id, status: 'sent', logId: 'log-1', sentAt: NOW },
      { id: t.invitations.created[1]?.id, status: 'failed', logId: null, sentAt: null },
      { id: t.invitations.created[2]?.id, status: 'suppressed', logId: null, sentAt: null },
    ]);
  });

  it('se detiene al llenar el lote y usa las etiquetas de CES', async () => {
    const t = setup();
    t.surveys.items = [surveyOf('s1', 'ces_post', 'ces', true), surveyOf('s2', 'nps_post', 'nps', true, 9)];
    t.invitations.bySurvey.set(
      's1',
      Array.from({ length: INVITATION_BATCH }, (_, i) => candidate(`o${i}`, `c${i}@x.pe`)),
    );
    const result = await t.send.execute();
    expect(result.candidates).toBe(INVITATION_BATCH);
    expect(t.invitations.windows).toHaveLength(1);
    expect(t.notifier.requests[0]?.variables).toMatchObject({
      minLabel: 'Muy difícil',
      maxLabel: 'Muy fácil',
    });
  });
});

describe('responder con el enlace', () => {
  function withInvitation(t: ReturnType<typeof setup>, type: SurveyType, patch: object = {}) {
    t.responses.byHash.set('hash:tok', {
      invitation: {
        id: 'inv-1',
        surveyId: 's1',
        customerId: 'c1',
        expiresAt: new Date(NOW.getTime() + DAY),
        respondedAt: null,
        ...patch,
      },
      survey: surveyOf('s1', 'nps_post', type, true).snapshot(),
    });
  }

  it('muestra la encuesta con su estado', async () => {
    const t = setup();
    expect(await t.get.execute(new GetSurveyByTokenQuery('tok'))).toMatchObject({
      ok: false,
      error: { code: 'feedback.invitation_not_found' },
    });
    withInvitation(t, 'nps');
    expect(await t.get.execute(new GetSurveyByTokenQuery('tok'))).toMatchObject({
      ok: true,
      value: { type: 'nps', scale: { min: 0, max: 10 }, status: 'open' },
    });
    withInvitation(t, 'nps', { respondedAt: NOW });
    expect(await t.get.execute(new GetSurveyByTokenQuery('tok'))).toMatchObject({
      value: { status: 'answered' },
    });
    withInvitation(t, 'nps', { expiresAt: NOW });
    expect(await t.get.execute(new GetSurveyByTokenQuery('tok'))).toMatchObject({
      value: { status: 'expired' },
    });
  });

  it('un promotor con cuenta pasa a reseñar; un detractor abre el seguimiento', async () => {
    const t = setup();
    withInvitation(t, 'nps');
    expect(await t.answer.execute(new AnswerSurveyCommand('tok', 10, null))).toEqual({
      ok: true,
      value: { npsCategory: 'promoter', nextStep: 'review' },
    });
    expect(t.responses.recorded[0]?.followUpId).toBeNull();
    expect(await t.answer.execute(new AnswerSurveyCommand('tok', 2, 'Tarde'))).toEqual({
      ok: true,
      value: { npsCategory: 'detractor', nextStep: 'none' },
    });
    expect(t.responses.recorded[1]?.followUpId).toEqual(expect.stringMatching(/^id-/));
  });

  it('un CSAT máximo de invitado no pasa a reseñar', async () => {
    const t = setup();
    withInvitation(t, 'csat', { customerId: null });
    expect(await t.answer.execute(new AnswerSurveyCommand('tok', 5, null))).toEqual({
      ok: true,
      value: { npsCategory: null, nextStep: 'none' },
    });
    withInvitation(t, 'csat');
    expect(await t.answer.execute(new AnswerSurveyCommand('tok', 5, null))).toMatchObject({
      value: { nextStep: 'review' },
    });
  });

  it('errores: enlace desconocido, puntaje inválido y carrera perdida', async () => {
    const t = setup();
    expect(await t.answer.execute(new AnswerSurveyCommand('tok', 9, null))).toMatchObject({
      error: { code: 'feedback.invitation_not_found' },
    });
    withInvitation(t, 'nps');
    expect(await t.answer.execute(new AnswerSurveyCommand('tok', 11, null))).toMatchObject({
      error: { code: 'feedback.invalid_score' },
    });
    t.responses.lostRace = true;
    expect(await t.answer.execute(new AnswerSurveyCommand('tok', 9, null))).toMatchObject({
      error: { code: 'feedback.already_answered' },
    });
  });
});

describe('backoffice de encuestas', () => {
  it('crea, lista y no repite el código', async () => {
    const t = setup();
    const created = await t.create.execute(new CreateSurveyCommand('csat_post', 'csat', DEFINITION));
    expect(created).toMatchObject({ ok: true, value: { code: 'csat_post', isActive: false } });
    expect(await t.create.execute(new CreateSurveyCommand('csat_post', 'csat', DEFINITION))).toMatchObject({
      error: { code: 'feedback.survey_code_taken' },
    });
    expect(await t.create.execute(new CreateSurveyCommand('x', 'csat', DEFINITION))).toMatchObject({
      error: { code: 'feedback.invalid_survey_code' },
    });
    expect((await t.list.execute()).map((s) => s.code)).toEqual(['csat_post']);
  });

  it('actualiza con versión y no guarda si no cambia nada', async () => {
    const t = setup();
    t.surveys.items = [surveyOf('s1', 'nps_post', 'nps', false)];
    expect(await t.update.execute(new UpdateSurveyCommand('otra', 0, DEFINITION, true))).toMatchObject({
      error: { code: 'feedback.survey_not_found' },
    });
    expect(await t.update.execute(new UpdateSurveyCommand('nps_post', 4, DEFINITION, true))).toMatchObject({
      error: { code: 'feedback.survey_version_mismatch', details: { currentVersion: 0 } },
    });
    expect(await t.update.execute(new UpdateSurveyCommand('nps_post', 0, DEFINITION, false))).toMatchObject({
      ok: true,
      value: { version: 0 },
    });
    expect(t.surveys.saved).toBe(0);
    expect(await t.update.execute(new UpdateSurveyCommand('nps_post', 0, DEFINITION, true))).toMatchObject({
      ok: true,
      value: { version: 1, isActive: true },
    });
    expect(
      await t.update.execute(new UpdateSurveyCommand('nps_post', 1, { ...DEFINITION, delayDays: 0 }, true)),
    ).toMatchObject({ error: { code: 'feedback.invalid_survey' } });
    t.surveys.conflictOnSave = true;
    expect(await t.update.execute(new UpdateSurveyCommand('nps_post', 1, DEFINITION, false))).toMatchObject({
      error: { code: 'feedback.survey_version_mismatch' },
    });
  });

  it('métricas por mes, tasa de respuesta y temas', async () => {
    const t = setup();
    t.surveys.items = [surveyOf('s1', 'nps_post', 'nps', true)];
    const from = new Date('2026-11-01T05:00:00Z');
    const to = new Date('2027-02-01T04:59:59Z');
    expect(await t.metrics.execute(new GetSurveyMetricsQuery('nps_post', to, from))).toMatchObject({
      error: { code: 'feedback.invalid_period' },
    });
    expect(await t.metrics.execute(new GetSurveyMetricsQuery('no', from, to))).toMatchObject({
      error: { code: 'feedback.survey_not_found' },
    });
    const result = await t.metrics.execute(new GetSurveyMetricsQuery('nps_post', from, to));
    if (!result.ok) throw result.error;
    expect(result.value).toMatchObject({
      invitations: 10,
      responseRate: 50,
      total: { responses: 5, score: 60, promoters: 4, detractors: 1 },
      themes: [{ theme: 'delivery', count: 2 }],
    });
    expect(result.value.months.map((m) => [m.month, m.responses, m.score])).toEqual([
      ['2026-12', 1, 100],
      ['2027-01', 4, 50],
    ]);
    (t.queries.invitationsSent as jest.Mock).mockResolvedValueOnce(0);
    const none = await t.metrics.execute(new GetSurveyMetricsQuery('nps_post', from, to));
    expect(none).toMatchObject({ ok: true, value: { responseRate: null } });
  });

  it('respuestas, temas y seguimientos', async () => {
    const t = setup();
    const filter = {
      surveyCode: null,
      category: null,
      needsFollowUp: true,
      withComment: false,
      theme: null,
      from: null,
      to: null,
      page: 1,
      pageSize: 20,
    };
    expect(await t.listResponses.execute(new ListResponsesQuery(filter))).toEqual({ items: [], total: 0 });
    expect(await t.getResponse.execute(new GetResponseQuery('r1'))).toMatchObject({
      ok: true,
      value: { id: 'r1' },
    });
    expect(await t.getResponse.execute(new GetResponseQuery('r2'))).toMatchObject({
      error: { code: 'feedback.response_not_found' },
    });
    expect(await t.setThemes.execute(new SetResponseThemesCommand('r1', ['price', 'delivery']))).toEqual({
      ok: true,
      value: { themes: ['delivery', 'price'] },
    });
    expect(await t.setThemes.execute(new SetResponseThemesCommand('r1', ['nope']))).toMatchObject({
      error: { code: 'feedback.invalid_theme' },
    });
    expect(await t.setThemes.execute(new SetResponseThemesCommand('r9', []))).toMatchObject({
      error: { code: 'feedback.response_not_found' },
    });
    const followFilter = {
      status: 'open' as const,
      overdue: false,
      assignedToStaffId: null,
      page: 1,
      pageSize: 20,
    };
    await t.listFollowUps.execute(new ListFollowUpsQuery(followFilter));
    expect(t.queries.followUps).toHaveBeenCalledWith(followFilter, NOW);
  });
});

describe('ManageFollowUpHandler', () => {
  const open = () =>
    FollowUp.restore({
      id: 'f1',
      responseId: 'r1',
      status: 'open',
      assignedToStaffId: null,
      note: null,
      dueAt: NOW,
      resolvedAt: null,
      resolvedByStaffId: null,
      version: 0,
    });

  it('asigna y resuelve con versión', async () => {
    const t = setup();
    expect(
      await t.manage.execute(
        new ManageFollowUpCommand('f1', 'staff-1', 0, { kind: 'assign', staffId: 'staff-1' }),
      ),
    ).toMatchObject({ error: { code: 'feedback.follow_up_not_found' } });
    t.followUps.item = open();
    expect(
      await t.manage.execute(
        new ManageFollowUpCommand('f1', 'staff-1', 0, { kind: 'assign', staffId: 'staff-1' }),
      ),
    ).toEqual({ ok: true, value: { id: 'f1', status: 'open', version: 1 } });
    expect(
      await t.manage.execute(
        new ManageFollowUpCommand('f1', 'staff-1', 0, { kind: 'resolve', note: 'Llamamos' }),
      ),
    ).toMatchObject({
      error: { code: 'feedback.follow_up_version_mismatch', details: { currentVersion: 1 } },
    });
    expect(
      await t.manage.execute(new ManageFollowUpCommand('f1', 'staff-1', 1, { kind: 'resolve', note: 'no' })),
    ).toMatchObject({ error: { code: 'feedback.invalid_follow_up_note' } });
    expect(
      await t.manage.execute(
        new ManageFollowUpCommand('f1', 'staff-1', 1, { kind: 'resolve', note: 'Llamamos' }),
      ),
    ).toEqual({ ok: true, value: { id: 'f1', status: 'resolved', version: 2 } });
  });

  it('un choque de concurrencia al guardar es 409', async () => {
    const t = setup();
    t.followUps.item = open();
    t.followUps.conflict = true;
    expect(
      await t.manage.execute(
        new ManageFollowUpCommand('f1', 'staff-1', 0, { kind: 'assign', staffId: null }),
      ),
    ).toMatchObject({ error: { code: 'feedback.follow_up_version_mismatch' } });
  });
});

import { scoreOf } from './metrics';
import { deliveryDelayOf, deliveryTrigger, SCALES, Survey, type SurveyDefinition } from './survey';
import {
  answerInvitation,
  FollowUp,
  type InvitationState,
  needsFollowUp,
  npsCategoryOf,
  themesOf,
} from './survey-response';

const NOW = new Date('2027-02-01T15:00:00Z');
const DEFINITION: SurveyDefinition = {
  name: '  NPS   después de la entrega ',
  delayDays: 7,
  frequencyDays: 90,
  question: 'Del 0 al 10, ¿qué tan probable es que nos recomiendes?',
  commentQuestion: '   ',
};

const counts = (entries: [number, number][]) => new Map(entries);

describe('Survey', () => {
  it('nace inactiva, con el código en minúsculas y los textos limpios', () => {
    const created = Survey.create('s1', ' NPS_Post ', 'nps', DEFINITION);
    if (!created.ok) throw created.error;
    expect(created.value.snapshot()).toMatchObject({
      code: 'nps_post',
      isActive: false,
      version: 0,
      name: 'NPS después de la entrega',
      commentQuestion: null,
    });
    expect(created.value.scale).toEqual(SCALES.nps);
    expect(created.value.code).toBe('nps_post');
    expect(created.value.type).toBe('nps');
  });

  it('rechaza código, tipo y definición inválidos', () => {
    expect(Survey.create('s', 'no válido', 'nps', DEFINITION)).toMatchObject({
      ok: false,
      error: { code: 'feedback.invalid_survey_code' },
    });
    expect(Survey.create('s', 'abc', 'xyz' as never, DEFINITION)).toMatchObject({
      ok: false,
      error: { code: 'feedback.invalid_survey_type' },
    });
    const bad = Survey.create('s', 'abc', 'csat', {
      name: 'x',
      delayDays: 0,
      frequencyDays: -1,
      question: 'corta',
      commentQuestion: 'x'.repeat(301),
    });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.code).toBe('feedback.invalid_survey');
    expect((bad.error.details as { problems: { field: string }[] }).problems.map((p) => p.field)).toEqual([
      'name',
      'question',
      'commentQuestion',
      'delayDays',
      'frequencyDays',
    ]);
  });

  it('update informa si cambió algo y valida', () => {
    const survey = Survey.create('s1', 'nps_post', 'nps', DEFINITION);
    if (!survey.ok) throw survey.error;
    const same = survey.value.update(DEFINITION, false);
    expect(same).toEqual({ ok: true, value: false });
    expect(survey.value.update(DEFINITION, true)).toEqual({ ok: true, value: true });
    expect(survey.value.snapshot().isActive).toBe(true);
    expect(survey.value.update({ ...DEFINITION, delayDays: 61 }, true).ok).toBe(false);
    survey.value.persistedAs(3);
    expect(survey.value.version).toBe(3);
  });

  it('lee y escribe el disparador de entrega', () => {
    expect(deliveryDelayOf('order.delivered+7d')).toBe(7);
    expect(deliveryDelayOf('order.completed')).toBeNull();
    expect(deliveryTrigger(12)).toBe('order.delivered+12d');
  });
});

describe('respuestas', () => {
  const invitation: InvitationState = {
    id: 'inv-1',
    surveyId: 's1',
    customerId: 'c1',
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    respondedAt: null,
  };

  it('clasifica NPS y decide el seguimiento por tipo', () => {
    expect([0, 6, 7, 8, 9, 10].map(npsCategoryOf)).toEqual([
      'detractor',
      'detractor',
      'passive',
      'passive',
      'promoter',
      'promoter',
    ]);
    expect([needsFollowUp('nps', 6), needsFollowUp('nps', 7)]).toEqual([true, false]);
    expect([needsFollowUp('csat', 2), needsFollowUp('csat', 3)]).toEqual([true, false]);
    expect([needsFollowUp('ces', 3), needsFollowUp('ces', 4)]).toEqual([true, false]);
  });

  it('un detractor abre el seguimiento a 48 h con el comentario limpio', () => {
    const answered = answerInvitation(invitation, 'nps', { score: 3, comment: '  Llegó tarde ' }, 'r1', NOW);
    expect(answered).toEqual({
      ok: true,
      value: {
        id: 'r1',
        invitationId: 'inv-1',
        surveyId: 's1',
        customerId: 'c1',
        score: 3,
        npsCategory: 'detractor',
        comment: 'Llegó tarde',
        respondedAt: NOW,
        followUpDueAt: new Date('2027-02-03T15:00:00Z'),
      },
    });
  });

  it('un CSAT alto no lleva categoría ni seguimiento', () => {
    const answered = answerInvitation(invitation, 'csat', { score: 5, comment: null }, 'r1', NOW);
    expect(answered).toMatchObject({
      ok: true,
      value: { npsCategory: null, comment: null, followUpDueAt: null },
    });
  });

  it('rechaza respondida, vencida, fuera de escala y comentario largo', () => {
    const code = (r: { ok: boolean; error?: { code: string } }) => r.error?.code;
    expect(
      code(
        answerInvitation({ ...invitation, respondedAt: NOW }, 'nps', { score: 9, comment: null }, 'r', NOW),
      ),
    ).toBe('feedback.already_answered');
    expect(
      code(answerInvitation({ ...invitation, expiresAt: NOW }, 'nps', { score: 9, comment: null }, 'r', NOW)),
    ).toBe('feedback.invitation_expired');
    expect(code(answerInvitation(invitation, 'csat', { score: 0, comment: null }, 'r', NOW))).toBe(
      'feedback.invalid_score',
    );
    expect(code(answerInvitation(invitation, 'nps', { score: 7.5, comment: null }, 'r', NOW))).toBe(
      'feedback.invalid_score',
    );
    expect(
      code(answerInvitation(invitation, 'nps', { score: 7, comment: 'x'.repeat(2_001) }, 'r', NOW)),
    ).toBe('feedback.invalid_comment');
  });

  it('normaliza los temas en el orden de la guía', () => {
    expect(themesOf([' price', 'delivery', 'price'])).toEqual({ ok: true, value: ['delivery', 'price'] });
    expect(themesOf(['weather'])).toMatchObject({ ok: false, error: { code: 'feedback.invalid_theme' } });
  });
});

describe('FollowUp', () => {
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

  it('se asigna, se resuelve con nota y después ya no cambia', () => {
    const followUp = open();
    expect(followUp.assign('staff-1').ok).toBe(true);
    expect(followUp.resolve('staff-2', 'abc', NOW)).toMatchObject({
      ok: false,
      error: { code: 'feedback.invalid_follow_up_note' },
    });
    expect(followUp.resolve('staff-2', '  Llamamos y reenviamos el pedido ', NOW).ok).toBe(true);
    expect(followUp.snapshot()).toMatchObject({
      status: 'resolved',
      note: 'Llamamos y reenviamos el pedido',
      assignedToStaffId: 'staff-1',
      resolvedByStaffId: 'staff-2',
      resolvedAt: NOW,
    });
    expect(followUp.assign(null)).toMatchObject({
      ok: false,
      error: { code: 'feedback.follow_up_resolved' },
    });
    expect(followUp.resolve('staff-2', 'Otra nota más', NOW).ok).toBe(false);
    followUp.persistedAs(2);
    expect(followUp.version).toBe(2);
  });

  it('sin responsable, queda como responsable quien lo cierra', () => {
    const followUp = open();
    followUp.resolve('staff-9', 'Se le devolvió el envío', NOW);
    expect(followUp.snapshot().assignedToStaffId).toBe('staff-9');
  });
});

describe('scoreOf', () => {
  it('NPS = % promotores − % detractores', () => {
    const score = scoreOf(
      'nps',
      counts([
        [10, 5],
        [9, 1],
        [8, 2],
        [3, 2],
      ]),
    );
    expect(score).toMatchObject({ responses: 10, score: 40, promoters: 6, passives: 2, detractors: 2 });
    expect(score.average).toBeCloseTo(8.1, 5);
  });

  it('CSAT y CES como % de satisfechos y vacío en null', () => {
    expect(
      scoreOf(
        'csat',
        counts([
          [5, 2],
          [4, 1],
          [2, 3],
        ]),
      ).score,
    ).toBe(50);
    expect(
      scoreOf(
        'ces',
        counts([
          [7, 1],
          [5, 1],
          [3, 1],
        ]),
      ).score,
    ).toBeCloseTo(66.7, 5);
    expect(scoreOf('nps', new Map())).toMatchObject({ responses: 0, score: null, average: null });
  });
});

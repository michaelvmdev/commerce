import { ConcurrencyConflictError, type DomainError, type Result } from '@commerce/kernel';

import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { ProductQuestion, QUESTION_LIMITS } from '../domain/question';
import { type DeliveredPurchase, type ReviewQueries } from './ports';
import {
  AnswerAsBuyerCommand,
  AnswerAsBuyerHandler,
  AskQuestionCommand,
  AskQuestionHandler,
  DeleteMyQuestionCommand,
  DeleteMyQuestionHandler,
  GetBackofficeQuestionHandler,
  GetBackofficeQuestionQuery,
  GetProductQuestionsHandler,
  GetProductQuestionsQuery,
  ListBackofficeQuestionsHandler,
  ListBackofficeQuestionsQuery,
  ListMyQuestionsHandler,
  ListMyQuestionsQuery,
  ManageQuestionCommand,
  ManageQuestionHandler,
  QuestionAnswerNotifications,
} from './question-commands';
import {
  type BackofficeQuestionDetail,
  type CustomerQuestionView,
  type QuestionContact,
  type QuestionQueries,
  type QuestionRepository,
} from './question-ports';

const NOW = new Date('2027-02-01T15:00:00Z');
const ASKER = 'customer-asker';
const BUYER = 'customer-buyer';
const STRANGER = 'customer-stranger';
const PRODUCT = 'product-1';
const STAFF = 'staff-1';
const QUESTION = '¿La talla M le queda a alguien de 1,70 m?';

const errorCode = <T>(result: Result<T, DomainError>) => (result.ok ? null : result.error.code);

const asked = (id = 'q-1') => {
  const result = ProductQuestion.ask({
    id,
    productId: PRODUCT,
    customerId: ASKER,
    displayName: 'Ana Q.',
    body: QUESTION,
    now: NOW,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
};

describe('ProductQuestion', () => {
  it('nace pendiente, con las marcas de los filtros y sin respuestas', () => {
    const question = ProductQuestion.ask({
      id: 'q-1',
      productId: PRODUCT,
      customerId: ASKER,
      displayName: 'Ana Q.',
      body: '  ¿Me escriben a ana@correo.pe para saber la talla?  ',
      now: NOW,
    });
    expect(question.ok && question.value.snapshot()).toMatchObject({
      status: 'pending',
      body: '¿Me escriben a ana@correo.pe para saber la talla?',
      flags: ['personal_data'],
      answers: [],
      version: 0,
    });
  });

  it('exige de 10 a 500 caracteres', () => {
    const base = { id: 'q', productId: PRODUCT, customerId: ASKER, displayName: 'Ana', now: NOW };
    expect(errorCode(ProductQuestion.ask({ ...base, body: '¿Talla?' }))).toBe('questions.invalid_question');
    expect(errorCode(ProductQuestion.ask({ ...base, body: 'x'.repeat(QUESTION_LIMITS.body + 1) }))).toBe(
      'questions.invalid_question',
    );
  });

  it('la respuesta de la tienda se publica y publica la pregunta pendiente', () => {
    const question = asked();
    expect(question.answerAsStore('a-1', STAFF, 'Sí, la M es para 1,68 a 1,74 m.', NOW).ok).toBe(true);
    const s = question.snapshot();
    expect(s).toMatchObject({ status: 'approved', publishedAt: NOW, moderatedByStaffId: STAFF });
    expect(s.answers[0]).toMatchObject({
      author: { type: 'staff', id: STAFF },
      displayName: 'Tienda',
      status: 'approved',
      publishedAt: NOW,
    });
    expect(question.answersCount).toBe(1);
    expect(question.newlyPublished).toEqual(['a-1']);
    question.persistedAs(1);
    expect(question.newlyPublished).toEqual([]);
  });

  it('no se responde una pregunta rechazada ni con un texto vacío', () => {
    const question = asked();
    expect(errorCode(question.answerAsStore('a-1', STAFF, ' ', NOW))).toBe('questions.invalid_answer');
    question.reject(STAFF, 'spam', null, NOW);
    expect(errorCode(question.answerAsStore('a-1', STAFF, 'Hola', NOW))).toBe('questions.rejected');
  });

  it('modera la pregunta: aprobar, rechazar con motivo de la guía y sin repetir', () => {
    const question = asked();
    expect(errorCode(question.reject(STAFF, 'other', null, NOW))).toBe('questions.invalid_rejection');
    expect(question.reject(STAFF, 'unrelated', null, NOW).ok).toBe(true);
    expect(question.snapshot().rejection).toEqual({ code: 'unrelated', reason: expect.any(String) });
    expect(errorCode(question.reject(STAFF, 'spam', null, NOW))).toBe('questions.already_rejected');
    expect(question.approve(STAFF, NOW).ok).toBe(true);
    expect(question.snapshot()).toMatchObject({ status: 'approved', rejection: null, publishedAt: NOW });
    expect(errorCode(question.approve(STAFF, NOW))).toBe('questions.already_approved');
  });

  it('el comprador responde una vez, no a su propia pregunta, y espera moderación', () => {
    const question = asked();
    question.approve(STAFF, NOW);
    expect(errorCode(question.answerAsBuyer('a-0', ASKER, 'Ana Q.', 'Yo misma', NOW))).toBe(
      'questions.own_question',
    );
    expect(question.answerAsBuyer('a-1', BUYER, 'Luis', 'A mí me quedó bien, mido 1,71.', NOW).ok).toBe(true);
    expect(question.snapshot().answers[0]).toMatchObject({ status: 'pending', isVerifiedBuyer: true });
    expect(question.answersCount).toBe(0);
    expect(errorCode(question.answerAsBuyer('a-2', BUYER, 'Luis', 'Otra vez', NOW))).toBe(
      'questions.already_answered',
    );
  });

  it('modera las respuestas de compradores y quita cualquiera', () => {
    const question = asked();
    question.answerAsBuyer('a-1', BUYER, 'Luis', 'A mí me quedó bien.', NOW);
    expect(errorCode(question.approveAnswer('a-1', STAFF, NOW))).toBe('questions.not_published');
    question.approve(STAFF, NOW);
    expect(errorCode(question.approveAnswer('nope', STAFF, NOW))).toBe('questions.answer_not_found');
    expect(question.approveAnswer('a-1', STAFF, NOW).ok).toBe(true);
    expect(question.newlyPublished).toEqual(['a-1']);
    expect(errorCode(question.approveAnswer('a-1', STAFF, NOW))).toBe('questions.answer_already_approved');
    expect(question.rejectAnswer('a-1', STAFF, 'offensive', null, NOW).ok).toBe(true);
    expect(errorCode(question.rejectAnswer('a-1', STAFF, 'offensive', null, NOW))).toBe(
      'questions.answer_already_rejected',
    );
    expect(errorCode(question.rejectAnswer('a-1', STAFF, 'other', '', NOW))).toBe(
      'questions.answer_already_rejected',
    );
    question.answerAsStore('a-2', STAFF, 'Gracias por preguntar.', NOW);
    expect(errorCode(question.rejectAnswer('a-2', STAFF, 'spam', null, NOW))).toBe('questions.store_answer');
    expect(question.removeAnswer('a-2').ok).toBe(true);
    expect(errorCode(question.removeAnswer('a-2'))).toBe('questions.answer_not_found');
    expect(question.snapshot().answers.map((a) => a.id)).toEqual(['a-1']);
  });

  it('pone un tope de respuestas por pregunta', () => {
    const question = asked();
    for (let i = 0; i < QUESTION_LIMITS.answers; i++) {
      question.answerAsStore(`a-${i}`, STAFF, `Respuesta ${i}`, NOW);
    }
    expect(errorCode(question.answerAsStore('extra', STAFF, 'Una más', NOW))).toBe(
      'questions.too_many_answers',
    );
  });
});

// ─── Casos de uso ────────────────────────────────────────────────────────────

class FakeQuestions implements QuestionRepository {
  readonly rows = new Map<string, ProductQuestion>();
  conflictsLeft = 0;

  async findById(id: string) {
    const row = this.rows.get(id);
    return row === undefined ? null : ProductQuestion.restore(row.snapshot());
  }
  async create(question: ProductQuestion) {
    this.rows.set(question.snapshot().id, ProductQuestion.restore(question.snapshot()));
  }
  async save(question: ProductQuestion, expectedVersion: number) {
    if (this.conflictsLeft > 0) {
      this.conflictsLeft -= 1;
      throw new ConcurrencyConflictError('ProductQuestion', question.snapshot().id);
    }
    if (this.rows.get(question.snapshot().id)?.version !== expectedVersion) {
      throw new ConcurrencyConflictError('ProductQuestion', question.snapshot().id);
    }
    question.persistedAs(expectedVersion + 1);
    this.rows.set(question.snapshot().id, ProductQuestion.restore(question.snapshot()));
  }
  async delete(question: ProductQuestion, expectedVersion: number) {
    if (this.rows.get(question.snapshot().id)?.version !== expectedVersion) {
      throw new ConcurrencyConflictError('ProductQuestion', question.snapshot().id);
    }
    this.rows.delete(question.snapshot().id);
  }
}

const viewOf = (question: ProductQuestion): CustomerQuestionView => {
  const s = question.snapshot();
  return {
    id: s.id,
    productId: s.productId,
    productTitle: 'Polo',
    productSlug: 'polo',
    body: s.body,
    status: s.status,
    rejectionReason: s.rejection?.reason ?? null,
    publishedAt: s.publishedAt,
    createdAt: s.createdAt,
    version: s.version,
    answers: [],
  };
};

function setup() {
  let seq = 0;
  const ids = { next: () => `id-${++seq}` };
  const clock = { now: () => NOW };
  const repo = new FakeQuestions();
  const authors = new Map<string, { firstName: string | null; lastName: string | null }>([
    [ASKER, { firstName: 'Ana', lastName: 'Quispe' }],
    [BUYER, { firstName: 'Luis', lastName: 'Rojas' }],
    [STRANGER, { firstName: 'Eva', lastName: null }],
  ]);
  const purchase: DeliveredPurchase = {
    orderLineId: 'line-1',
    orderId: 'order-1',
    orderNumber: 10458,
    productId: PRODUCT,
    variantId: null,
    productTitle: 'Polo',
    variantTitle: null,
    deliveredAt: NOW,
  };
  const ledger = {
    deliveredLine: async (customerId: string) => (customerId === BUYER ? purchase : null),
    pendingForCustomer: async () => [],
    author: async (customerId: string) => authors.get(customerId) ?? null,
  };
  const products = {
    publishedProductId: async (slug: string) => (slug === 'polo' ? PRODUCT : null),
  } as unknown as ReviewQueries;
  const contacts = new Map<string, QuestionContact | null>();
  const queries: QuestionQueries = {
    publicQuestions: async () => ({ items: [], total: 0 }),
    forCustomer: async (customerId) =>
      [...repo.rows.values()].filter((row) => row.askedBy(customerId)).map(viewOf),
    backofficeList: async () => ({ items: [], total: 3 }),
    backofficeDetail: async (id) =>
      repo.rows.has(id) ? ({ id, version: repo.rows.get(id)?.version } as BackofficeQuestionDetail) : null,
    contact: async (id) =>
      contacts.has(id)
        ? (contacts.get(id) ?? null)
        : { email: 'ana@correo.pe', firstName: 'Ana', productTitle: 'Polo', productSlug: 'polo' },
  };
  const sent: NotificationRequest[] = [];
  const notifier: Notifier = {
    notify: async (request) => {
      sent.push(request);
      return { status: 'sent', logId: `log-${sent.length}` };
    },
  };
  const notifications = new QuestionAnswerNotifications(queries, notifier, {
    storefrontUrl: 'https://tienda.pe/',
  });
  return {
    repo,
    sent,
    contacts,
    ask: new AskQuestionHandler(repo, queries, products, ledger, ids, clock),
    mine: new ListMyQuestionsHandler(queries),
    remove: new DeleteMyQuestionHandler(repo),
    answer: new AnswerAsBuyerHandler(repo, ledger, ids, clock),
    product: new GetProductQuestionsHandler(products, queries),
    list: new ListBackofficeQuestionsHandler(queries),
    detail: new GetBackofficeQuestionHandler(queries),
    manage: new ManageQuestionHandler(repo, queries, notifications, ids, clock),
  };
}

async function askedQuestion(t: ReturnType<typeof setup>) {
  const result = await t.ask.execute(new AskQuestionCommand(ASKER, 'polo', QUESTION));
  if (!result.ok) throw new Error(result.error.code);
  return result.value.id;
}

describe('preguntas: tienda y cliente', () => {
  it('pregunta sobre una ficha publicada con su nombre visible', async () => {
    const t = setup();
    const result = await t.ask.execute(new AskQuestionCommand(ASKER, 'polo', QUESTION));
    expect(result.ok && result.value).toMatchObject({ status: 'pending', version: 0, productId: PRODUCT });
    expect([...t.repo.rows.values()][0]?.snapshot().displayName).toBe('Ana Q.');
    expect(await t.mine.execute(new ListMyQuestionsQuery(ASKER))).toHaveLength(1);
    expect(errorCode(await t.ask.execute(new AskQuestionCommand(ASKER, 'otra', QUESTION)))).toBe(
      'catalog.product_not_found',
    );
    expect(errorCode(await t.ask.execute(new AskQuestionCommand('nadie', 'polo', QUESTION)))).toBe(
      'customers.not_found',
    );
    expect(errorCode(await t.ask.execute(new AskQuestionCommand(ASKER, 'polo', 'corta')))).toBe(
      'questions.invalid_question',
    );
  });

  it('lista las publicadas de la ficha', async () => {
    const t = setup();
    const page = await t.product.execute(
      new GetProductQuestionsQuery('polo', { sort: 'recent', page: 1, pageSize: 20 }),
    );
    expect(page.ok && page.value).toMatchObject({ productId: PRODUCT, total: 0, sort: 'recent' });
    expect(
      errorCode(
        await t.product.execute(
          new GetProductQuestionsQuery('no', { sort: 'recent', page: 1, pageSize: 20 }),
        ),
      ),
    ).toBe('catalog.product_not_found');
  });

  it('quien preguntó la retira con la versión que vio', async () => {
    const t = setup();
    const id = await askedQuestion(t);
    expect(errorCode(await t.remove.execute(new DeleteMyQuestionCommand(BUYER, id, 0)))).toBe(
      'questions.not_found',
    );
    expect(errorCode(await t.remove.execute(new DeleteMyQuestionCommand(ASKER, id, 3)))).toBe(
      'questions.version_mismatch',
    );
    expect((await t.remove.execute(new DeleteMyQuestionCommand(ASKER, id, 0))).ok).toBe(true);
    expect(t.repo.rows.size).toBe(0);
  });

  it('responde solo quien compró y recibió, sobre una pregunta publicada, con reintento', async () => {
    const t = setup();
    const id = await askedQuestion(t);
    const body = 'Mido 1,71 y la M me quedó perfecta.';
    expect(errorCode(await t.answer.execute(new AnswerAsBuyerCommand(BUYER, id, body)))).toBe(
      'questions.not_found',
    );
    await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 0, { kind: 'moderate', decision: { approve: true } }),
    );
    expect(errorCode(await t.answer.execute(new AnswerAsBuyerCommand(STRANGER, id, body)))).toBe(
      'questions.not_verified_purchase',
    );
    expect(errorCode(await t.answer.execute(new AnswerAsBuyerCommand('nadie', id, body)))).toBe(
      'customers.not_found',
    );
    t.repo.conflictsLeft = 1;
    const answered = await t.answer.execute(new AnswerAsBuyerCommand(BUYER, id, body));
    expect(answered.ok && answered.value).toEqual({ id: expect.any(String), status: 'pending' });
    expect(errorCode(await t.answer.execute(new AnswerAsBuyerCommand(BUYER, id, body)))).toBe(
      'questions.already_answered',
    );
  });

  it('tras tres conflictos de versión seguidos, se rinde', async () => {
    const t = setup();
    const id = await askedQuestion(t);
    await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 0, { kind: 'moderate', decision: { approve: true } }),
    );
    t.repo.conflictsLeft = 3;
    await expect(
      t.answer.execute(new AnswerAsBuyerCommand(BUYER, id, 'A mí me quedó bien.')),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);
  });
});

describe('preguntas: backoffice', () => {
  it('responde como la tienda: publica todo y avisa a quien preguntó', async () => {
    const t = setup();
    const id = await askedQuestion(t);
    const result = await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 0, { kind: 'answer', body: 'Sí: la M es para 1,68 a 1,74 m.' }),
    );
    expect(result.ok && result.value).toMatchObject({ id, version: 1 });
    expect(t.repo.rows.get(id)?.snapshot().status).toBe('approved');
    expect(t.sent).toEqual([
      expect.objectContaining({
        template: 'question_answered',
        to: 'ana@correo.pe',
        customerId: ASKER,
        idempotencyKey: expect.stringMatching(/^question_answered:id-/),
        source: { type: 'product_question', id },
        variables: expect.objectContaining({
          customerName: 'Ana',
          answeredByStore: true,
          productUrl: 'https://tienda.pe/productos/polo#preguntas',
        }),
      }),
    ]);
  });

  it('publica la respuesta de un comprador y la avisa; sin cuenta activa no avisa', async () => {
    const t = setup();
    const id = await askedQuestion(t);
    await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 0, { kind: 'moderate', decision: { approve: true } }),
    );
    const answered = await t.answer.execute(new AnswerAsBuyerCommand(BUYER, id, 'A mí me quedó bien.'));
    if (!answered.ok) throw new Error(answered.error.code);
    t.contacts.set(id, null);
    const approved = await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 2, {
        kind: 'moderate_answer',
        answerId: answered.value.id,
        decision: { approve: true },
      }),
    );
    expect(approved.ok).toBe(true);
    expect(t.sent).toEqual([]);
    const rejected = await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 3, {
        kind: 'moderate_answer',
        answerId: answered.value.id,
        decision: { approve: false, code: 'spam', note: null },
      }),
    );
    expect(rejected.ok).toBe(true);
    const removed = await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 4, { kind: 'remove_answer', answerId: answered.value.id }),
    );
    expect(removed.ok).toBe(true);
    expect(t.repo.rows.get(id)?.snapshot().answers).toEqual([]);
  });

  it('rechaza, controla la versión y responde 404 si no existe', async () => {
    const t = setup();
    const id = await askedQuestion(t);
    expect(
      errorCode(
        await t.manage.execute(
          new ManageQuestionCommand(id, STAFF, 9, { kind: 'moderate', decision: { approve: true } }),
        ),
      ),
    ).toBe('questions.version_mismatch');
    expect(
      errorCode(
        await t.manage.execute(
          new ManageQuestionCommand('nope', STAFF, 0, { kind: 'moderate', decision: { approve: true } }),
        ),
      ),
    ).toBe('questions.not_found');
    const rejected = await t.manage.execute(
      new ManageQuestionCommand(id, STAFF, 0, {
        kind: 'moderate',
        decision: { approve: false, code: 'personal_data', note: null },
      }),
    );
    expect(rejected.ok).toBe(true);
    expect(
      errorCode(
        await t.manage.execute(
          new ManageQuestionCommand(id, STAFF, 1, {
            kind: 'moderate',
            decision: { approve: false, code: 'spam', note: null },
          }),
        ),
      ),
    ).toBe('questions.already_rejected');
    t.repo.conflictsLeft = 1;
    expect(
      errorCode(
        await t.manage.execute(
          new ManageQuestionCommand(id, STAFF, 1, { kind: 'moderate', decision: { approve: true } }),
        ),
      ),
    ).toBe('questions.version_mismatch');
  });

  it('lista y muestra el detalle', async () => {
    const t = setup();
    const id = await askedQuestion(t);
    const filter = {
      status: null,
      productId: null,
      unanswered: false,
      pendingAnswers: false,
      q: null,
      page: 1,
      pageSize: 20,
    };
    expect(await t.list.execute(new ListBackofficeQuestionsQuery(filter))).toEqual({ items: [], total: 3 });
    expect((await t.detail.execute(new GetBackofficeQuestionQuery(id))).ok).toBe(true);
    expect(errorCode(await t.detail.execute(new GetBackofficeQuestionQuery('nope')))).toBe(
      'questions.not_found',
    );
  });
});

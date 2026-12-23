import { ConcurrencyConflictError, type DomainError, type Result } from '@commerce/kernel';

import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { type RatingSettings } from '../domain/rating';
import { Review } from '../domain/review';
import {
  type BackofficeReviewDetail,
  type CustomerReviewView,
  type DeliveredPurchase,
  type RatingSettingsRow,
  type RatingSettingsStore,
  type ReviewableProduct,
  type ReviewQueries,
  type ReviewRepository,
  type ReviewRequestCandidate,
  type ReviewRequestStore,
  type SaveOptions,
} from './ports';
import {
  DeleteReviewHandler,
  EditReviewHandler,
  GetBackofficeReviewHandler,
  GetProductReviewsHandler,
  GetRatingSettingsHandler,
  ListBackofficeReviewsHandler,
  ListMyReviewsHandler,
  ListReviewableProductsHandler,
  ModerateReviewCommand,
  ModerateReviewHandler,
  RecomputeRatingsHandler,
  RemoveRatingSettingsCommand,
  RemoveRatingSettingsHandler,
  ReportReviewCommand,
  ReportReviewHandler,
  RespondReviewCommand,
  RespondReviewHandler,
  SetRatingSettingsCommand,
  SetRatingSettingsHandler,
  VoteReviewCommand,
  VoteReviewHandler,
  WriteReviewCommand,
  WriteReviewHandler,
  EditReviewCommand,
  DeleteReviewCommand,
  GetProductReviewsQuery,
  ListMyReviewsQuery,
  ListReviewableProductsQuery,
  ListBackofficeReviewsQuery,
  GetBackofficeReviewQuery,
} from './review-commands';
import { REVIEW_REQUEST_POLICY, SendReviewRequestsHandler } from './review-requests';

const NOW = new Date('2027-01-20T15:00:00Z');
const AUTHOR = 'customer-author';
const OTHER = 'customer-other';
const PRODUCT = 'product-1';
const CONTENT = { rating: 4, title: 'Buena', body: 'La tela es suave y no se encogió al lavarla.' };

const errorCode = <T>(result: Result<T, DomainError>) => (result.ok ? null : result.error.code);

const purchase: DeliveredPurchase = {
  orderLineId: 'line-1',
  orderId: 'order-1',
  orderNumber: 10458,
  productId: PRODUCT,
  variantId: 'variant-1',
  productTitle: 'Polo',
  variantTitle: 'M / Rojo',
  deliveredAt: NOW,
};

class FakeRepository implements ReviewRepository {
  readonly rows = new Map<string, Review>();
  readonly saves: { id: string; options: SaveOptions }[] = [];
  readonly reporters = new Set<string>();
  conflictsLeft = 0;
  votes = new Map<string, boolean>();

  async findById(id: string) {
    const row = this.rows.get(id);
    return row === undefined ? null : Review.restore(row.snapshot());
  }
  async create(review: Review) {
    const duplicate = [...this.rows.values()].some(
      (row) =>
        row.snapshot().customerId === review.snapshot().customerId && row.productId === review.productId,
    );
    if (duplicate) return false;
    this.rows.set(review.snapshot().id, review);
    return true;
  }
  async save(review: Review, expectedVersion: number, options: SaveOptions = {}) {
    if (this.conflictsLeft > 0) {
      this.conflictsLeft -= 1;
      throw new ConcurrencyConflictError('Review', review.snapshot().id);
    }
    const stored = this.rows.get(review.snapshot().id);
    if (stored === undefined || stored.version !== expectedVersion) {
      throw new ConcurrencyConflictError('Review', review.snapshot().id);
    }
    if (options.report !== undefined) {
      const key = `${review.snapshot().id}:${options.report.customerId}`;
      if (this.reporters.has(key)) return false;
      this.reporters.add(key);
    }
    review.persistedAs(expectedVersion + 1);
    this.rows.set(review.snapshot().id, Review.restore(review.snapshot()));
    this.saves.push({ id: review.snapshot().id, options });
    return true;
  }
  async delete(review: Review, expectedVersion: number) {
    if (this.rows.get(review.snapshot().id)?.version !== expectedVersion) {
      throw new ConcurrencyConflictError('Review', review.snapshot().id);
    }
    this.rows.delete(review.snapshot().id);
  }
  async vote(reviewId: string, customerId: string, helpful: boolean | null) {
    const key = `${reviewId}:${customerId}`;
    if (helpful === null) this.votes.delete(key);
    else this.votes.set(key, helpful);
    const mine = [...this.votes.entries()].filter(([k]) => k.startsWith(`${reviewId}:`));
    return { yes: mine.filter(([, v]) => v).length, no: mine.filter(([, v]) => !v).length };
  }
}

const viewOf = (review: Review): CustomerReviewView => {
  const s = review.snapshot();
  return {
    id: s.id,
    productId: s.productId,
    productTitle: 'Polo',
    productSlug: 'polo',
    variantTitle: null,
    status: s.status,
    ...s.content,
    rejectionReason: s.rejection?.reason ?? null,
    response: s.response,
    helpfulYes: s.helpfulYes,
    helpfulNo: s.helpfulNo,
    publishedAt: s.publishedAt,
    editedAt: s.editedAt,
    createdAt: s.createdAt,
    version: s.version,
  };
};

function setup() {
  let seq = 0;
  const ids = { next: () => `0193a1b2-c3d4-7e5f-8a6b-${String(++seq).padStart(12, '0')}` };
  const clock = { now: () => NOW };
  const repo = new FakeRepository();
  const authors = new Map<string, { firstName: string | null; lastName: string | null }>([
    [AUTHOR, { firstName: 'Ana', lastName: 'Quispe' }],
    [OTHER, { firstName: 'Luis', lastName: null }],
  ]);
  const delivered = new Map<string, DeliveredPurchase>([[`${AUTHOR}:${PRODUCT}`, purchase]]);
  const ledger = {
    pending: [] as ReviewableProduct[],
    deliveredLine: async (customerId: string, productId: string) =>
      delivered.get(`${customerId}:${productId}`) ?? null,
    pendingForCustomer: async () => ledger.pending,
    author: async (customerId: string) => authors.get(customerId) ?? null,
  };
  const queries: ReviewQueries = {
    publishedProductId: async (slug) => (slug === 'polo' ? PRODUCT : null),
    productSummary: async () => ({
      count: 1,
      average: 4,
      bayesian: 4.18,
      histogram: { '1': 0, '2': 0, '3': 0, '4': 1, '5': 0 },
      fit: null,
    }),
    publicReviews: async () => ({ items: [], total: 0 }),
    publicReview: async (id) => {
      const row = repo.rows.get(id);
      return row?.isPublic ? { id, customerId: row.snapshot().customerId } : null;
    },
    forCustomer: async (customerId) =>
      [...repo.rows.values()].filter((row) => row.belongsTo(customerId)).map(viewOf),
    backofficeList: async () => ({ items: [], total: 0 }),
    backofficeDetail: async (id) =>
      repo.rows.has(id) ? ({ id } as unknown as BackofficeReviewDetail) : null,
  };
  const settingsRows: RatingSettingsRow[] = [
    { scope: 'global', meanRating: 4.2, confidenceWeight: 10, updatedAt: NOW },
  ];
  const settings = {
    upserts: [] as { scope: string; settings: RatingSettings }[],
    list: async () => settingsRows,
    perProduct: async () => [
      { count: 2, sum: 9 },
      { count: 4, sum: 16 },
    ],
    categoryExists: async (id: string) => id === '0193a1b2-c3d4-7e5f-8a6b-00000000ca7e',
    upsert: async (scope: string, value: RatingSettings) => {
      settings.upserts.push({ scope, settings: value });
    },
    remove: async (scope: string) => scope === '0193a1b2-c3d4-7e5f-8a6b-00000000ca7e',
    recomputeAll: async () => 7,
  };
  const settingsStore: RatingSettingsStore = settings;

  return {
    repo,
    ledger,
    queries,
    settings,
    write: new WriteReviewHandler(repo, ledger, queries, ids, clock),
    edit: new EditReviewHandler(repo, queries, clock),
    remove: new DeleteReviewHandler(repo),
    mine: new ListMyReviewsHandler(queries),
    pending: new ListReviewableProductsHandler(ledger),
    product: new GetProductReviewsHandler(queries),
    vote: new VoteReviewHandler(repo, queries),
    report: new ReportReviewHandler(repo, queries, ids),
    list: new ListBackofficeReviewsHandler(queries),
    detail: new GetBackofficeReviewHandler(queries),
    moderate: new ModerateReviewHandler(repo, clock),
    respond: new RespondReviewHandler(repo, clock),
    getSettings: new GetRatingSettingsHandler(settingsStore),
    setSettings: new SetRatingSettingsHandler(settingsStore),
    removeSettings: new RemoveRatingSettingsHandler(settingsStore),
    recompute: new RecomputeRatingsHandler(settingsStore),
  };
}

async function writtenAndApproved(t: ReturnType<typeof setup>) {
  const written = await t.write.execute(new WriteReviewCommand(AUTHOR, PRODUCT, CONTENT));
  if (!written.ok) throw new Error(written.error.code);
  await t.moderate.execute(new ModerateReviewCommand(written.value.id, 'staff-1', 0, { approve: true }));
  return written.value.id;
}

describe('reseñas del cliente', () => {
  it('escribe la reseña de lo que recibió: pendiente, con su nombre visible', async () => {
    const t = setup();
    const result = await t.write.execute(new WriteReviewCommand(AUTHOR, PRODUCT, CONTENT));
    expect(result.ok && result.value).toMatchObject({ status: 'pending', rating: 4, version: 0 });
    const stored = [...t.repo.rows.values()][0]?.snapshot();
    expect(stored).toMatchObject({ displayName: 'Ana Q.', orderLineId: 'line-1', variantId: 'variant-1' });
    expect(await t.mine.execute(new ListMyReviewsQuery(AUTHOR))).toHaveLength(1);
  });

  it('sin cuenta activa, sin compra entregada, contenido inválido o repetida, no', async () => {
    const t = setup();
    expect(errorCode(await t.write.execute(new WriteReviewCommand('ghost', PRODUCT, CONTENT)))).toBe(
      'customers.not_found',
    );
    expect(errorCode(await t.write.execute(new WriteReviewCommand(OTHER, PRODUCT, CONTENT)))).toBe(
      'reviews.not_verified_purchase',
    );
    expect(errorCode(await t.write.execute(new WriteReviewCommand(AUTHOR, PRODUCT, { rating: 0 })))).toBe(
      'reviews.invalid_review',
    );
    await t.write.execute(new WriteReviewCommand(AUTHOR, PRODUCT, CONTENT));
    expect(errorCode(await t.write.execute(new WriteReviewCommand(AUTHOR, PRODUCT, CONTENT)))).toBe(
      'reviews.already_reviewed',
    );
  });

  it('solo lista para reseñar las fichas visibles', async () => {
    const t = setup();
    t.ledger.pending = [
      { ...purchase, slug: 'polo', imageUrl: null, published: true },
      { ...purchase, productId: 'p2', slug: 'oculto', imageUrl: null, published: false },
    ];
    const result = await t.pending.execute(new ListReviewableProductsQuery(AUTHOR));
    expect(result.map((p) => p.slug)).toEqual(['polo']);
  });

  it('edita su reseña (vuelve a moderación) y la retira, con versión', async () => {
    const t = setup();
    const id = await writtenAndApproved(t);
    expect(
      errorCode(await t.edit.execute(new EditReviewCommand(AUTHOR, id, 0, { ...CONTENT, rating: 2 }))),
    ).toBe('reviews.version_mismatch');
    expect(errorCode(await t.edit.execute(new EditReviewCommand(OTHER, id, 1, CONTENT)))).toBe(
      'reviews.not_found',
    );
    expect(errorCode(await t.edit.execute(new EditReviewCommand(AUTHOR, id, 1, { rating: 9 })))).toBe(
      'reviews.invalid_review',
    );
    const edited = await t.edit.execute(new EditReviewCommand(AUTHOR, id, 1, { ...CONTENT, rating: 2 }));
    expect(edited.ok && edited.value).toMatchObject({ status: 'pending', rating: 2, version: 2 });

    t.repo.conflictsLeft = 1;
    expect(errorCode(await t.edit.execute(new EditReviewCommand(AUTHOR, id, 2, CONTENT)))).toBe(
      'reviews.version_mismatch',
    );

    expect(errorCode(await t.remove.execute(new DeleteReviewCommand(AUTHOR, id, 0)))).toBe(
      'reviews.version_mismatch',
    );
    expect((await t.remove.execute(new DeleteReviewCommand(AUTHOR, id, 2))).ok).toBe(true);
    expect(t.repo.rows.size).toBe(0);
    expect(errorCode(await t.remove.execute(new DeleteReviewCommand(AUTHOR, id, 2)))).toBe(
      'reviews.not_found',
    );
  });
});

describe('reseñas en la tienda', () => {
  it('la ficha publicada trae su valoración y la página pedida', async () => {
    const t = setup();
    const filter = { rating: null, sort: 'helpful' as const, page: 1, pageSize: 10 };
    const result = await t.product.execute(new GetProductReviewsQuery('polo', filter));
    expect(result.ok && result.value).toMatchObject({ productId: PRODUCT, total: 0, sort: 'helpful' });
    expect(errorCode(await t.product.execute(new GetProductReviewsQuery('nada', filter)))).toBe(
      'catalog.product_not_found',
    );
  });

  it('vota otra persona, sobre una publicada', async () => {
    const t = setup();
    const written = await t.write.execute(new WriteReviewCommand(AUTHOR, PRODUCT, CONTENT));
    const id = written.ok ? written.value.id : '';
    expect(errorCode(await t.vote.execute(new VoteReviewCommand(OTHER, id, true)))).toBe('reviews.not_found');
    await t.moderate.execute(new ModerateReviewCommand(id, 'staff-1', 0, { approve: true }));
    expect(errorCode(await t.vote.execute(new VoteReviewCommand(AUTHOR, id, true)))).toBe(
      'reviews.own_review',
    );
    const voted = await t.vote.execute(new VoteReviewCommand(OTHER, id, true));
    expect(voted.ok && voted.value).toEqual({ helpfulYes: 1, helpfulNo: 0 });
    const removed = await t.vote.execute(new VoteReviewCommand(OTHER, id, null));
    expect(removed.ok && removed.value).toEqual({ helpfulYes: 0, helpfulNo: 0 });
  });

  it('reportar la deja flagged (visible); una sola vez por cliente; reintenta un choque', async () => {
    const t = setup();
    const id = await writtenAndApproved(t);
    expect(errorCode(await t.report.execute(new ReportReviewCommand(OTHER, id, 'nope', null)))).toBe(
      'reviews.invalid_report',
    );
    t.repo.conflictsLeft = 1;
    expect((await t.report.execute(new ReportReviewCommand(OTHER, id, 'spam', null))).ok).toBe(true);
    expect(t.repo.rows.get(id)?.status).toBe('flagged');
    expect(t.repo.saves.at(-1)?.options.report).toMatchObject({ customerId: OTHER, reason: 'spam' });
    expect(errorCode(await t.report.execute(new ReportReviewCommand(OTHER, id, 'spam', null)))).toBe(
      'reviews.already_reported',
    );
    expect(errorCode(await t.report.execute(new ReportReviewCommand(AUTHOR, id, 'spam', null)))).toBe(
      'reviews.own_review',
    );

    t.repo.conflictsLeft = 3;
    await expect(t.report.execute(new ReportReviewCommand('third', id, 'fake', null))).rejects.toBeInstanceOf(
      ConcurrencyConflictError,
    );
  });
});

describe('moderación', () => {
  it('aprueba o rechaza cerrando los reportes; respeta la versión', async () => {
    const t = setup();
    const written = await t.write.execute(new WriteReviewCommand(AUTHOR, PRODUCT, CONTENT));
    const id = written.ok ? written.value.id : '';
    expect(
      errorCode(await t.moderate.execute(new ModerateReviewCommand('none', 'staff-1', 0, { approve: true }))),
    ).toBe('reviews.not_found');
    expect(
      errorCode(await t.moderate.execute(new ModerateReviewCommand(id, 'staff-1', 5, { approve: true }))),
    ).toBe('reviews.version_mismatch');

    const approved = await t.moderate.execute(new ModerateReviewCommand(id, 'staff-1', 0, { approve: true }));
    expect(approved.ok && approved.value).toMatchObject({ status: 'approved', version: 1 });
    expect(t.repo.saves.at(-1)?.options.resolveReports).toEqual({
      resolution: 'dismissed',
      staffId: 'staff-1',
      at: NOW,
    });
    expect(
      errorCode(await t.moderate.execute(new ModerateReviewCommand(id, 'staff-1', 1, { approve: true }))),
    ).toBe('reviews.already_approved');

    const rejected = await t.moderate.execute(
      new ModerateReviewCommand(id, 'staff-1', 1, { approve: false, code: 'spam', note: null }),
    );
    expect(rejected.ok && rejected.value.status).toBe('rejected');
    expect(t.repo.saves.at(-1)?.options.resolveReports?.resolution).toBe('upheld');

    t.repo.conflictsLeft = 1;
    expect(
      errorCode(await t.moderate.execute(new ModerateReviewCommand(id, 'staff-1', 2, { approve: true }))),
    ).toBe('reviews.version_mismatch');
  });

  it('responde y quita la respuesta', async () => {
    const t = setup();
    const id = await writtenAndApproved(t);
    expect(errorCode(await t.respond.execute(new RespondReviewCommand('none', 'staff-1', 0, 'Hola')))).toBe(
      'reviews.not_found',
    );
    expect(errorCode(await t.respond.execute(new RespondReviewCommand(id, 'staff-1', 0, 'Hola')))).toBe(
      'reviews.version_mismatch',
    );
    expect(errorCode(await t.respond.execute(new RespondReviewCommand(id, 'staff-1', 1, null)))).toBe(
      'reviews.no_response',
    );
    const answered = await t.respond.execute(new RespondReviewCommand(id, 'staff-1', 1, '¡Gracias!'));
    expect(answered.ok && answered.value.response?.body).toBe('¡Gracias!');
    const removed = await t.respond.execute(new RespondReviewCommand(id, 'staff-1', 2, null));
    expect(removed.ok && removed.value.response).toBeNull();
    t.repo.conflictsLeft = 1;
    expect(errorCode(await t.respond.execute(new RespondReviewCommand(id, 'staff-1', 3, 'Otra')))).toBe(
      'reviews.version_mismatch',
    );
  });

  it('bandeja y detalle', async () => {
    const t = setup();
    const id = await writtenAndApproved(t);
    const filter = {
      status: null,
      productId: null,
      rating: null,
      reported: false,
      flagged: false,
      q: null,
      page: 1,
      pageSize: 20,
    };
    expect(await t.list.execute(new ListBackofficeReviewsQuery(filter))).toEqual({ items: [], total: 0 });
    expect((await t.detail.execute(new GetBackofficeReviewQuery(id))).ok).toBe(true);
    expect(errorCode(await t.detail.execute(new GetBackofficeReviewQuery('none')))).toBe('reviews.not_found');
  });
});

describe('parámetros del promedio bayesiano', () => {
  const CATEGORY = '0193a1b2-c3d4-7e5f-8a6b-00000000ca7e';

  it('lista con los sugeridos', async () => {
    const t = setup();
    expect(await t.getSettings.execute()).toMatchObject({
      settings: [{ scope: 'global' }],
      suggested: { meanRating: 4.17, confidenceWeight: 3 },
    });
  });

  it('valida, guarda y recalcula; categoría existente', async () => {
    const t = setup();
    const set = (scope: string, meanRating: number, confidenceWeight: number) =>
      t.setSettings.execute(new SetRatingSettingsCommand(scope, { meanRating, confidenceWeight }));
    expect(await set('global', 4.2, 10)).toEqual({ ok: true, value: { recomputed: 7 } });
    expect(await set(CATEGORY, 3.85, 0)).toEqual({ ok: true, value: { recomputed: 7 } });
    expect(t.settings.upserts.map((u) => u.scope)).toEqual(['global', CATEGORY]);
    expect(errorCode(await set('global', 5.1, 10))).toBe('reviews.invalid_settings');
    expect(errorCode(await set('global', 4.123, 10))).toBe('reviews.invalid_settings');
    expect(errorCode(await set('global', 4, 1.5))).toBe('reviews.invalid_settings');
    expect(errorCode(await set('global', 4, 10_001))).toBe('reviews.invalid_settings');
    expect(errorCode(await set('ropa', 4, 10))).toBe('catalog.category_not_found');
    expect(errorCode(await set('0193a1b2-c3d4-7e5f-8a6b-000000000000', 4, 10))).toBe(
      'catalog.category_not_found',
    );
  });

  it('quita los de una categoría, nunca los globales; recalcula a pedido', async () => {
    const t = setup();
    expect(errorCode(await t.removeSettings.execute(new RemoveRatingSettingsCommand('global')))).toBe(
      'reviews.global_settings_required',
    );
    expect(errorCode(await t.removeSettings.execute(new RemoveRatingSettingsCommand('otra')))).toBe(
      'reviews.settings_not_found',
    );
    expect(await t.removeSettings.execute(new RemoveRatingSettingsCommand(CATEGORY))).toEqual({
      ok: true,
      value: { recomputed: 7 },
    });
    expect(await t.recompute.execute()).toEqual({ recomputed: 7 });
  });
});

describe('solicitud de reseña por correo', () => {
  const candidate = (orderId: string): ReviewRequestCandidate => ({
    orderId,
    orderNumber: 10458,
    customerId: AUTHOR,
    email: 'ana@correo.pe',
    firstName: null,
    products: [{ productId: PRODUCT, title: 'Polo', slug: 'polo' }],
  });

  it('pide reseñar lo entregado hace 5 a 30 días y registra cada resultado', async () => {
    const recorded: { orderId: string; status: string; logId: string | null }[] = [];
    let window: { from: Date; to: Date; limit: number } | null = null;
    const store: ReviewRequestStore = {
      candidates: async (from, to, limit) => {
        window = { from, to, limit };
        return [candidate('o-1'), candidate('o-2'), candidate('o-3')];
      },
      record: async (c, status, logId) => {
        recorded.push({ orderId: c.orderId, status, logId });
      },
    };
    const sent: NotificationRequest[] = [];
    const outcomes = ['sent', 'failed', 'suppressed'] as const;
    const notifier: Notifier = {
      notify: async (request) => {
        sent.push(request);
        return { status: outcomes[sent.length - 1] ?? 'sent', logId: `log-${sent.length}` };
      },
    };
    const handler = new SendReviewRequestsHandler(
      store,
      notifier,
      { storefrontUrl: 'https://tienda.pe/' },
      { now: () => NOW },
    );

    expect(await handler.execute()).toEqual({ candidates: 3, sent: 1, skipped: 1, failed: 1 });
    expect(window).toEqual({
      from: new Date('2026-12-21T15:00:00Z'),
      to: new Date('2027-01-15T15:00:00Z'),
      limit: REVIEW_REQUEST_POLICY.batchSize,
    });
    expect(sent[0]).toEqual({
      template: 'review_request',
      to: 'ana@correo.pe',
      customerId: AUTHOR,
      idempotencyKey: 'review_request:o-1',
      source: { type: 'order', id: 'o-1' },
      variables: {
        customerName: 'cliente',
        orderNumber: '#10458',
        products: [{ title: 'Polo', url: `https://tienda.pe/cuenta/resenas?producto=${PRODUCT}` }],
        reviewUrl: 'https://tienda.pe/cuenta/resenas',
      },
    });
    expect(recorded).toEqual([
      { orderId: 'o-1', status: 'sent', logId: 'log-1' },
      { orderId: 'o-2', status: 'failed', logId: 'log-2' },
      { orderId: 'o-3', status: 'suppressed', logId: 'log-3' },
    ]);
  });
});

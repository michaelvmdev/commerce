import { beforeEach, describe, expect, it, vi } from 'vitest';
import { placeName } from '@/lib/peru';

vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn() }));

const { shopCall } = await import('@/lib/server/shop');
const { cancelReturn, requestReturn } = await import('@/features/returns/actions');
const { cancelLoyaltyCoupon, redeemPoints } = await import('@/features/loyalty/actions');
const reviews = await import('@/features/reviews/account-actions');
const { reviewBody, reviewSchema } = await import('@/features/reviews/review-schema');

const ORDER = '01a2c04f-160c-716b-a628-4404f824ed99';
const LINE = '01a2b5ae-5c61-76af-bcb7-fadb0a8e7001';
const KEY = '01a2c04f-160c-716b-a628-4404f824ed00';
const REVIEW = {
  rating: 4,
  title: '',
  body: '',
  fit: '' as const,
  wouldRecommend: 'yes' as const,
  aspects: { quality: 5, value: 0, comfort: 0 },
};

beforeEach(() => {
  vi.mocked(shopCall).mockReset();
});

describe('nombres de lugares', () => {
  it('título con artículos en minúscula', () => {
    expect(placeName('MADRE DE DIOS')).toBe('Madre de Dios');
    expect(placeName('SAN JUAN DE LURIGANCHO')).toBe('San Juan de Lurigancho');
    expect(placeName('LA LIBERTAD')).toBe('La Libertad');
    expect(placeName('CARMEN DE LA LEGUA-REYNOSO')).toBe('Carmen de la Legua-Reynoso');
  });
});

describe('devoluciones', () => {
  it('solicita con clave de idempotencia y comentario opcional', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { id: 'r1', status: 'approved' } });
    const input = { reasonCode: 'changed_mind', items: [{ orderLineId: LINE, quantity: 1 }], comment: ' ' };
    expect(await requestReturn(ORDER, input, KEY)).toEqual({
      ok: true,
      data: { returnId: 'r1', status: 'approved' },
    });
    expect(shopCall).toHaveBeenCalledWith(`/store/orders/${ORDER}/returns`, {
      method: 'POST',
      auth: 'required',
      idempotencyKey: KEY,
      body: { reasonCode: 'changed_mind', items: [{ orderLineId: LINE, quantity: 1 }] },
    });
    await requestReturn(ORDER, { ...input, comment: 'Me queda chico' }, KEY);
    expect(shopCall).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ body: expect.objectContaining({ comment: 'Me queda chico' }) }),
    );
    expect(await requestReturn(ORDER, { ...input, items: [] }, KEY)).toMatchObject({
      ok: false,
      message: 'Elige al menos un producto.',
    });
    expect(await requestReturn('x', input, KEY)).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 422, detail: 'Venció el plazo' } });
    expect(await requestReturn(ORDER, input, KEY)).toMatchObject({ ok: false, message: 'Venció el plazo' });
  });

  it('cancela con la versión', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: {} });
    expect(await cancelReturn(ORDER, LINE, 2)).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenCalledWith(`/store/orders/${ORDER}/returns/${LINE}/cancel`, {
      method: 'POST',
      auth: 'required',
      body: { version: 2 },
    });
    expect(await cancelReturn(ORDER, 'x', 2)).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 409 } });
    expect(await cancelReturn(ORDER, LINE, 2)).toMatchObject({ ok: false });
  });
});

describe('puntos', () => {
  it('canjea y anula cupones', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { coupon: { code: 'PTS-ABC' }, balance: 0 } });
    expect(await redeemPoints(500)).toEqual({ ok: true, data: { code: 'PTS-ABC' } });
    expect(shopCall).toHaveBeenCalledWith(
      '/customers/me/loyalty/redemptions',
      expect.objectContaining({ method: 'POST', body: { points: 500 }, idempotencyKey: expect.any(String) }),
    );
    expect(await redeemPoints(0)).toMatchObject({ ok: false });
    await cancelLoyaltyCoupon(LINE);
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/loyalty/coupons/${LINE}`, {
      method: 'DELETE',
      auth: 'required',
    });
    expect(await cancelLoyaltyCoupon('x')).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 422, detail: 'Saldo insuficiente' },
    });
    expect(await redeemPoints(500)).toMatchObject({ ok: false, message: 'Saldo insuficiente' });
    expect(await cancelLoyaltyCoupon(LINE)).toMatchObject({ ok: false });
  });
});

describe('reseñas y preguntas propias', () => {
  it('arma la reseña sin los campos vacíos', () => {
    expect(reviewBody(reviewSchema.parse(REVIEW))).toEqual({
      rating: 4,
      title: null,
      body: null,
      fit: null,
      wouldRecommend: true,
      aspects: [{ aspect: 'quality', rating: 5 }],
    });
    expect(
      reviewBody(
        reviewSchema.parse({
          ...REVIEW,
          title: 'Bueno',
          body: 'Me gustó mucho, buena tela.',
          fit: 'large',
          wouldRecommend: 'no',
        }),
      ),
    ).toMatchObject({
      title: 'Bueno',
      fit: 'large',
      wouldRecommend: false,
    });
    expect(reviewBody(reviewSchema.parse({ ...REVIEW, wouldRecommend: '' })).wouldRecommend).toBeNull();
    expect(reviewSchema.safeParse({ ...REVIEW, body: 'corto' }).success).toBe(false);
    expect(reviewSchema.safeParse({ ...REVIEW, rating: 0 }).success).toBe(false);
  });

  it('escribe, edita, borra y borra preguntas', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { id: 'x', status: 'pending' } });
    await reviews.writeReview(ORDER, REVIEW);
    expect(shopCall).toHaveBeenLastCalledWith(
      '/customers/me/reviews',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ productId: ORDER, rating: 4 }),
      }),
    );
    await reviews.editReview(LINE, 2, REVIEW);
    expect(shopCall).toHaveBeenLastCalledWith(
      `/customers/me/reviews/${LINE}`,
      expect.objectContaining({ method: 'PUT', body: expect.objectContaining({ version: 2 }) }),
    );
    await reviews.deleteReview(LINE, 2);
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/reviews/${LINE}?version=2`, {
      method: 'DELETE',
      auth: 'required',
    });
    await reviews.deleteQuestion(LINE, 1);
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/questions/${LINE}?version=1`, {
      method: 'DELETE',
      auth: 'required',
    });
    for (const result of [
      await reviews.writeReview('x', REVIEW),
      await reviews.writeReview(ORDER, { ...REVIEW, rating: 9 }),
      await reviews.editReview('x', 1, REVIEW),
      await reviews.editReview(LINE, 1, { ...REVIEW, rating: 0 }),
      await reviews.deleteReview('x', 1),
      await reviews.deleteQuestion(LINE, 1.5),
    ]) {
      expect(result.ok).toBe(false);
    }
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 409, detail: 'Cambió' } });
    for (const result of [
      await reviews.writeReview(ORDER, REVIEW),
      await reviews.editReview(LINE, 1, REVIEW),
      await reviews.deleteReview(LINE, 1),
      await reviews.deleteQuestion(LINE, 1),
    ]) {
      expect(result).toMatchObject({ ok: false, message: 'Cambió' });
    }
  });
});

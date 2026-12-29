import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn() }));
vi.mock('@/lib/server/cart-cookie', () => ({ signedIn: vi.fn(), keepCartToken: vi.fn() }));

const { shopCall } = await import('@/lib/server/shop');
const { signedIn, keepCartToken } = await import('@/lib/server/cart-cookie');
const { answerQuestion, askQuestion, reportReview, voteReview } = await import('./actions');
const { subscribeProductAlert } = await import('@/features/catalog/alerts');
const { addToCart } = await import('@/features/cart/add-to-cart');

const REVIEW = '01a2b5ae-5c61-76af-bcb7-fadb0a8e782c';

beforeEach(() => {
  vi.mocked(shopCall).mockReset();
  vi.mocked(signedIn).mockResolvedValue(true);
});

describe('reseñas y preguntas', () => {
  it('sin sesión piden ingresar y no llaman al backend', async () => {
    vi.mocked(signedIn).mockResolvedValue(false);
    for (const result of [
      await voteReview(REVIEW, true),
      await reportReview(REVIEW, { reason: 'spam' }),
      await askQuestion('polo', 'una pregunta larga'),
      await answerQuestion(REVIEW, 'sí'),
    ]) {
      expect(result).toMatchObject({ ok: false, loginRequired: true });
    }
    expect(shopCall).not.toHaveBeenCalled();
  });

  it('votar y quitar el voto', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { helpfulYes: 2, helpfulNo: 0 } });
    expect(await voteReview(REVIEW, true)).toEqual({ ok: true, data: { helpfulYes: 2, helpfulNo: 0 } });
    expect(shopCall).toHaveBeenCalledWith(`/store/reviews/${REVIEW}/vote`, {
      method: 'PUT',
      body: { helpful: true },
      auth: 'required',
    });
    await voteReview(REVIEW, null);
    expect(shopCall).toHaveBeenLastCalledWith(`/store/reviews/${REVIEW}/vote`, {
      method: 'DELETE',
      auth: 'required',
    });
    expect(await voteReview('x', true)).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 422, code: 'reviews.own_review', detail: 'Es tuya' },
    });
    expect(await voteReview(REVIEW, false)).toEqual({
      ok: false,
      message: 'Es tuya',
      code: 'reviews.own_review',
    });
  });

  it('reportar exige detalle con «otro»', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: undefined });
    expect(await reportReview(REVIEW, { reason: 'other' })).toEqual({
      ok: false,
      message: 'Cuéntanos el motivo.',
    });
    expect(await reportReview(REVIEW, { reason: 'x' })).toMatchObject({ ok: false });
    expect(await reportReview(REVIEW, { reason: 'other', details: 'Insulta' })).toEqual({
      ok: true,
      data: null,
    });
    expect(shopCall).toHaveBeenCalledWith(`/store/reviews/${REVIEW}/reports`, {
      method: 'POST',
      body: { reason: 'other', details: 'Insulta' },
      auth: 'required',
    });
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 409 } });
    expect(await reportReview(REVIEW, { reason: 'spam' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('cambió'),
    });
  });

  it('preguntar y responder validan el largo', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: {} });
    expect(await askQuestion('polo', 'corta')).toMatchObject({ ok: false });
    expect(await askQuestion('polo', '¿Encoge al lavarlo?')).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenCalledWith('/store/products/polo/questions', {
      method: 'POST',
      body: { body: '¿Encoge al lavarlo?' },
      auth: 'required',
    });
    expect(await answerQuestion(REVIEW, ' ')).toMatchObject({ ok: false });
    expect(await answerQuestion(REVIEW, 'No encoge')).toEqual({ ok: true, data: null });
    vi.mocked(shopCall).mockResolvedValue({
      ok: false,
      problem: { status: 422, detail: 'Solo compradores' },
    });
    expect(await answerQuestion(REVIEW, 'No encoge')).toMatchObject({
      ok: false,
      message: 'Solo compradores',
    });
    expect(await askQuestion('polo', '¿Encoge al lavarlo?')).toMatchObject({ ok: false });
  });
});

describe('avisos y carrito', () => {
  it('aviso: sin sesión pide el correo', async () => {
    vi.mocked(signedIn).mockResolvedValue(false);
    expect(
      await subscribeProductAlert({ kind: 'back-in-stock', variantId: REVIEW, email: ' ' }),
    ).toMatchObject({ ok: false });
    expect(
      await subscribeProductAlert({ kind: 'back-in-stock', variantId: REVIEW, email: 'no' }),
    ).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: { status: 'created' } });
    expect(await subscribeProductAlert({ kind: 'price-drop', variantId: REVIEW, email: 'a@b.pe' })).toEqual({
      ok: true,
      data: { status: 'created' },
    });
    expect(shopCall).toHaveBeenCalledWith('/store/product-alerts/price-drop', {
      method: 'POST',
      body: { variantId: REVIEW, email: 'a@b.pe' },
    });
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 409, detail: 'Ya hay stock' } });
    expect(
      await subscribeProductAlert({ kind: 'back-in-stock', variantId: REVIEW, email: 'a@b.pe' }),
    ).toMatchObject({ message: 'Ya hay stock' });
  });

  it('agregar al carrito guarda el token del invitado', async () => {
    expect(await addToCart('x', 1)).toMatchObject({ ok: false });
    expect(await addToCart(REVIEW, 0)).toMatchObject({ ok: false });
    vi.mocked(shopCall).mockResolvedValue({
      ok: true,
      value: { cartToken: 'tok', cart: { totals: { itemCount: 3 } } },
    });
    expect(await addToCart(REVIEW, 2)).toEqual({ ok: true, data: { itemCount: 3 } });
    expect(shopCall).toHaveBeenCalledWith('/store/cart/items', {
      method: 'POST',
      body: { variantId: REVIEW, quantity: 2 },
    });
    expect(keepCartToken).toHaveBeenCalledWith('tok');
    vi.mocked(shopCall).mockResolvedValue({ ok: false, problem: { status: 422, detail: 'Sin stock' } });
    expect(await addToCart(REVIEW, 2)).toMatchObject({ ok: false, message: 'Sin stock' });
  });
});

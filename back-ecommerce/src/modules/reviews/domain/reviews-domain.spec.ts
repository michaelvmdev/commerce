import { displayNameOf, screenText } from './moderation';
import { bayesianRating, suggestedSettings, summarizeRatings, wilsonLowerBound } from './rating';
import { rejectionLabel, Review, type ReviewContentInput, validateContent, validateReport } from './review';

const NOW = new Date('2027-01-20T15:00:00Z');
const LATER = new Date('2027-01-21T15:00:00Z');
const BODY = 'La tela es suave y no se encogió después de varias lavadas.';

const content = (overrides: Partial<ReviewContentInput> = {}): ReviewContentInput => ({
  rating: 5,
  title: 'Muy buena tela',
  body: BODY,
  fit: 'true_to_size',
  wouldRecommend: true,
  aspects: [{ aspect: 'quality', rating: 5 }],
  ...overrides,
});

const written = (overrides: Partial<ReviewContentInput> = {}): Review => {
  const result = Review.write({
    id: 'review-1',
    productId: 'product-1',
    variantId: 'variant-1',
    customerId: 'customer-1',
    orderLineId: 'line-1',
    displayName: 'Ana Q.',
    content: content(overrides),
    now: NOW,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
};

const approved = (): Review => {
  const review = written();
  review.approve('staff-1', NOW);
  return review;
};

describe('screenText (filtros automáticos)', () => {
  it('no marca una reseña normal, tampoco una queja fuerte', () => {
    expect(screenText('Muy buena', BODY)).toEqual([]);
    expect(screenText('Una estafa', 'Llegó roto, una basura, nunca más compro aquí.')).toEqual([]);
    expect(screenText(null, '')).toEqual([]);
  });

  it('marca datos personales: correo, celular y números largos', () => {
    expect(screenText('Escríbeme a ana.quispe@gmail.com')).toEqual(['personal_data']);
    expect(screenText('Llámame al +51 987 654 321')).toEqual(['personal_data']);
    expect(screenText('Mi DNI es 45678912')).toEqual(['personal_data']);
  });

  it('marca enlaces, groserías (sin tildes ni mayúsculas) y spam', () => {
    expect(screenText('Más barato en www.otra-tienda.pe')).toEqual(['link']);
    expect(screenText('Compra en ofertas.com/polos')).toEqual(['link']);
    expect(screenText('Qué IMBÉCIL el repartidor')).toEqual(['profanity']);
    expect(screenText('buenooooooooo')).toEqual(['spam']);
    expect(screenText('ESTE PRODUCTO ES LO MEJOR DEL MUNDO')).toEqual(['spam']);
    expect(screenText('polo polo polo polo polo polo polo bonito')).toEqual(['spam']);
  });

  it('junta varias marcas en orden fijo', () => {
    expect(screenText('mierda', 'visita www.spam.com o llama al 987654321')).toEqual([
      'personal_data',
      'link',
      'profanity',
    ]);
  });
});

describe('displayNameOf', () => {
  it('nombre y la inicial del apellido; «Cliente» sin nombre', () => {
    expect(displayNameOf('Juan Carlos', 'pérez díaz')).toBe('Juan P.');
    expect(displayNameOf('Ana', null)).toBe('Ana');
    expect(displayNameOf(null, 'Quispe')).toBe('Cliente');
    expect(displayNameOf('  ', '')).toBe('Cliente');
  });
});

describe('valoración', () => {
  it('promedio bayesiano: se acerca a m con pocas reseñas', () => {
    expect(bayesianRating(0, 0, { meanRating: 4.2, confidenceWeight: 10 })).toBeNull();
    expect(bayesianRating(5, 1, { meanRating: 4.2, confidenceWeight: 10 })).toBeCloseTo(4.2727, 3);
    expect(bayesianRating(9, 2, null)).toBe(4.5);
    expect(bayesianRating(9, 2, { meanRating: 4.2, confidenceWeight: 0 })).toBe(4.5);
  });

  it('resume cantidad, promedio, histograma y ajuste de talla', () => {
    const summary = summarizeRatings(
      [
        { rating: 5, fit: 'small' },
        { rating: 4, fit: 'small' },
        { rating: 2, fit: 'large' },
        { rating: 5, fit: null },
      ],
      { meanRating: 4.2, confidenceWeight: 10 },
    );
    expect(summary).toEqual({
      count: 4,
      average: 4,
      bayesian: 4.143,
      histogram: { '1': 0, '2': 1, '3': 0, '4': 1, '5': 2 },
      fit: { small: 2, trueToSize: 0, large: 1, verdict: 'small' },
    });
  });

  it('sin reseñas o sin opinión de talla, nulos; empate de talla sin veredicto', () => {
    expect(summarizeRatings([], null)).toEqual({
      count: 0,
      average: null,
      bayesian: null,
      histogram: { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 },
      fit: null,
    });
    expect(
      summarizeRatings(
        [
          { rating: 3, fit: 'small' },
          { rating: 3, fit: 'large' },
        ],
        null,
      ).fit?.verdict,
    ).toBeNull();
  });

  it('Wilson no premia a 1 de 1 frente a 90 de 100', () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    expect(wilsonLowerBound(1, 0)).toBeLessThan(wilsonLowerBound(90, 10));
    expect(wilsonLowerBound(90, 10)).toBeCloseTo(0.8256, 3);
  });

  it('sugiere m = promedio del catálogo y C = mediana de reseñas por producto', () => {
    expect(suggestedSettings([])).toBeNull();
    expect(suggestedSettings([{ count: 0, sum: 0 }])).toBeNull();
    expect(
      suggestedSettings([
        { count: 1, sum: 5 },
        { count: 3, sum: 12 },
        { count: 10, sum: 40 },
      ]),
    ).toEqual({ meanRating: 4.07, confidenceWeight: 3 });
    expect(
      suggestedSettings([
        { count: 1, sum: 4 },
        { count: 2, sum: 8 },
      ]),
    ).toEqual({ meanRating: 4, confidenceWeight: 2 });
  });
});

describe('validateContent', () => {
  it('normaliza espacios y vacíos', () => {
    const result = validateContent(content({ title: '  Muy   buena  ', body: '   ', aspects: undefined }));
    expect(result.ok && result.value).toEqual({
      rating: 5,
      title: 'Muy buena',
      body: null,
      fit: 'true_to_size',
      wouldRecommend: true,
      aspects: [],
    });
    const bare = validateContent({ rating: 3 });
    expect(bare.ok && bare.value).toEqual({
      rating: 3,
      title: null,
      body: null,
      fit: null,
      wouldRecommend: null,
      aspects: [],
    });
  });

  it('junta todos los problemas en un 422', () => {
    const result = validateContent({
      rating: 6,
      title: 'x'.repeat(161),
      body: 'Muy corto',
      fit: 'tight',
      aspects: [
        { aspect: 'color', rating: 4 },
        { aspect: 'quality', rating: 4 },
        { aspect: 'quality', rating: 3 },
        { aspect: 'value', rating: 0 },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('reviews.invalid_review');
    expect((result.error.details as { problems: { field: string }[] }).problems.map((p) => p.field)).toEqual([
      'rating',
      'title',
      'body',
      'fit',
      'aspects[0]',
      'aspects[2]',
      'aspects[3]',
    ]);
  });
});

describe('Review', () => {
  it('nace pendiente, verificada, con las marcas de los filtros', () => {
    const review = written({ body: 'Me llegó bien, escríbeme a ana@correo.pe si quieres.' });
    expect(review.status).toBe('pending');
    expect(review.isPublic).toBe(false);
    expect(review.version).toBe(0);
    expect(review.productId).toBe('product-1');
    expect(review.belongsTo('customer-1')).toBe(true);
    expect(review.belongsTo('customer-2')).toBe(false);
    expect(review.snapshot()).toMatchObject({
      flags: ['personal_data'],
      isVerifiedPurchase: true,
      publishedAt: null,
      createdAt: NOW,
    });
    review.persistedAs(1);
    expect(review.version).toBe(1);
  });

  it('no nace con contenido inválido', () => {
    const result = Review.write({
      id: 'r',
      productId: 'p',
      variantId: null,
      customerId: 'c',
      orderLineId: 'l',
      displayName: 'Ana',
      content: { rating: 0 },
      now: NOW,
    });
    expect(result.ok).toBe(false);
  });

  it('aprobar publica y descarta los reportes; dos veces es 409', () => {
    const review = written();
    const result = review.approve('staff-1', NOW);
    expect(result.ok && result.value).toBe('dismissed');
    expect(review.snapshot()).toMatchObject({
      status: 'approved',
      publishedAt: NOW,
      moderatedAt: NOW,
      moderatedByStaffId: 'staff-1',
    });
    expect(review.isPublic).toBe(true);
    const again = review.approve('staff-1', LATER);
    expect(!again.ok && again.error.code).toBe('reviews.already_approved');
  });

  it('un reporte deja la publicada como flagged (visible); mantenerla conserva su fecha', () => {
    const review = approved();
    expect(review.flag()).toBe(true);
    expect(review.status).toBe('flagged');
    expect(review.isPublic).toBe(true);
    expect(review.flag()).toBe(false);
    review.approve('staff-2', LATER);
    expect(review.snapshot()).toMatchObject({ status: 'approved', publishedAt: NOW, moderatedAt: LATER });
    expect(written().flag()).toBe(false);
  });

  it('rechazar exige un motivo de la guía; con «other», una nota', () => {
    const review = approved();
    const invalid = review.reject('staff-1', 'other', ' no ', LATER);
    expect(!invalid.ok && invalid.error.code).toBe('reviews.invalid_rejection');
    const unknown = review.reject('staff-1', 'negative' as never, null, LATER);
    expect(unknown.ok).toBe(false);
    const tooLong = review.reject('staff-1', 'spam', 'x'.repeat(251), LATER);
    expect(tooLong.ok).toBe(false);

    const result = review.reject('staff-1', 'personal_data', null, LATER);
    expect(result.ok && result.value).toBe('upheld');
    expect(review.snapshot()).toMatchObject({
      status: 'rejected',
      rejection: { code: 'personal_data', reason: rejectionLabel('personal_data') },
      publishedAt: null,
      moderatedAt: LATER,
    });
    const again = review.reject('staff-1', 'spam', null, LATER);
    expect(!again.ok && again.error.code).toBe('reviews.already_rejected');

    const other = written();
    other.reject('staff-1', 'other', 'Habla de otro producto distinto', LATER);
    expect(other.snapshot().rejection).toEqual({ code: 'other', reason: 'Habla de otro producto distinto' });
  });

  it('editar vuelve a moderación y limpia el rechazo', () => {
    const review = written();
    review.reject('staff-1', 'offensive', null, NOW);
    const result = review.edit(content({ title: 'Lo corregí', body: `${BODY} Ver www.algo.com` }), LATER);
    expect(result.ok).toBe(true);
    expect(review.snapshot()).toMatchObject({
      status: 'pending',
      rejection: null,
      publishedAt: null,
      editedAt: LATER,
      flags: ['link'],
      content: { title: 'Lo corregí' },
    });
    expect(review.edit({ rating: 9 }, LATER).ok).toBe(false);
  });

  it('respuesta de la tienda: valida, reemplaza y se quita; no en una rechazada', () => {
    const review = approved();
    expect(review.respond('staff-1', ' x ', LATER).ok).toBe(false);
    expect(review.respond('staff-1', 'x'.repeat(2001), LATER).ok).toBe(false);
    expect(review.respond('staff-1', ' ¡Gracias, Ana! ', LATER).ok).toBe(true);
    expect(review.snapshot().response).toEqual({ body: '¡Gracias, Ana!', at: LATER, staffId: 'staff-1' });
    expect(review.removeResponse().ok).toBe(true);
    expect(review.snapshot().response).toBeNull();
    const none = review.removeResponse();
    expect(!none.ok && none.error.code).toBe('reviews.no_response');

    review.reject('staff-1', 'spam', null, LATER);
    const rejected = review.respond('staff-1', 'Gracias', LATER);
    expect(!rejected.ok && rejected.error.code).toBe('reviews.rejected');
  });
});

describe('validateReport', () => {
  it('motivo conocido; detalle opcional salvo con «other»', () => {
    expect(validateReport('spam', '  ')).toEqual({ ok: true, value: { reason: 'spam', details: null } });
    expect(validateReport('fake', ' Nunca compró ').ok && validateReport('fake', ' x ')).toMatchObject({
      ok: true,
    });
    expect(validateReport('unknown', null).ok).toBe(false);
    expect(validateReport('spam', 'x'.repeat(1001)).ok).toBe(false);
    expect(validateReport('other', 'no').ok).toBe(false);
    expect(validateReport('other', 'Insulta a otra clienta').ok).toBe(true);
  });
});

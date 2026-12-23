/**
 * Valoración de un producto (doc 07 §1.6), desnormalizada en `products` y recalculada al publicar,
 * rechazar, editar o borrar una reseña: cantidad, promedio, distribución por estrella, resumen del
 * ajuste de talla y el **promedio bayesiano** con que la tienda ordena por valoración.
 */
export type ReviewFit = 'small' | 'true_to_size' | 'large';

/** Parámetros del promedio bayesiano: `m` (promedio de referencia) y `C` (peso de confianza). */
export interface RatingSettings {
  readonly meanRating: number;
  readonly confidenceWeight: number;
}

export interface PublicRating {
  readonly rating: number;
  readonly fit: ReviewFit | null;
}

export interface FitSummary {
  readonly small: number;
  readonly trueToSize: number;
  readonly large: number;
  /** Lo que dice la mayoría (empate o sin respuestas: null). */
  readonly verdict: ReviewFit | null;
}

export interface RatingSummary {
  readonly count: number;
  /** Con 2 decimales; null sin reseñas. */
  readonly average: number | null;
  /** Con 3 decimales; null sin reseñas (un producto sin valorar no compite en el orden). */
  readonly bayesian: number | null;
  /** Reseñas por estrella, siempre con las 5 claves. */
  readonly histogram: Readonly<Record<'1' | '2' | '3' | '4' | '5', number>>;
  /** null si nadie opinó sobre la talla. */
  readonly fit: FitSummary | null;
}

const round = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

/**
 * `(C × m + Σ calificaciones) / (C + n)`: con pocas reseñas el resultado se acerca a `m`; con muchas,
 * al promedio real. Sin parámetros vale el promedio.
 */
export function bayesianRating(sum: number, count: number, settings: RatingSettings | null): number | null {
  if (count === 0) return null;
  if (settings === null || settings.confidenceWeight <= 0) return sum / count;
  return (settings.confidenceWeight * settings.meanRating + sum) / (settings.confidenceWeight + count);
}

export function summarizeRatings(
  reviews: readonly PublicRating[],
  settings: RatingSettings | null,
): RatingSummary {
  const histogram = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  let sum = 0;
  const fits = { small: 0, true_to_size: 0, large: 0 };
  for (const review of reviews) {
    const star = String(review.rating) as keyof typeof histogram;
    histogram[star] += 1;
    sum += review.rating;
    if (review.fit !== null) fits[review.fit] += 1;
  }
  const count = reviews.length;
  const bayesian = bayesianRating(sum, count, settings);
  const answered = fits.small + fits.true_to_size + fits.large;
  const ranked = (Object.entries(fits) as [ReviewFit, number][]).sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  const verdict = first !== undefined && first[1] > 0 && first[1] !== second?.[1] ? first[0] : null;
  return {
    count,
    average: count === 0 ? null : round(sum / count, 2),
    bayesian: bayesian === null ? null : round(bayesian, 3),
    histogram,
    fit:
      answered === 0
        ? null
        : { small: fits.small, trueToSize: fits.true_to_size, large: fits.large, verdict },
  };
}

/**
 * Límite inferior del intervalo de Wilson (95 %) de la proporción de votos «útil»: ordena las
 * reseñas «más útiles» sin premiar a una con 1 voto de 1 frente a otra con 90 de 100.
 */
export function wilsonLowerBound(yes: number, no: number, z = 1.96): number {
  const n = yes + no;
  if (n === 0) return 0;
  const p = yes / n;
  const z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / (1 + z2 / n);
}

/** Parámetros sugeridos (doc 07 §1.6): `m` = promedio del catálogo, `C` = mediana de reseñas por producto. */
export function suggestedSettings(
  perProduct: readonly { readonly count: number; readonly sum: number }[],
): RatingSettings | null {
  const reviewed = perProduct.filter((product) => product.count > 0);
  if (reviewed.length === 0) return null;
  const total = reviewed.reduce((acc, product) => acc + product.count, 0);
  const sum = reviewed.reduce((acc, product) => acc + product.sum, 0);
  const counts = reviewed.map((product) => product.count).sort((a, b) => a - b);
  const middle = Math.floor(counts.length / 2);
  const median =
    counts.length % 2 === 1 ? (counts[middle] ?? 0) : ((counts[middle - 1] ?? 0) + (counts[middle] ?? 0)) / 2;
  return { meanRating: round(sum / total, 2), confidenceWeight: Math.max(1, Math.round(median)) };
}

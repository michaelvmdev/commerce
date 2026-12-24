/**
 * RFM (doc 08 §3.3): recencia (días desde la última compra), frecuencia (pedidos de los últimos
 * 365 días) y monto (gasto neto de los últimos 365 días), cada uno de 1 a 5 por quintiles entre los
 * clientes que alguna vez compraron. El segmento sale de la recencia y del promedio de frecuencia y
 * monto (`fm`), con la tabla de abajo (la primera fila que calza gana).
 */

/** Ventana de la frecuencia y el monto. */
export const RFM_PERIOD_DAYS = 365;

export interface RfmSegmentRule {
  readonly code: string;
  readonly name: string;
  /** Qué hacer con ellos (para el backoffice). */
  readonly action: string;
  readonly recency: readonly [number, number];
  readonly frequencyMonetary: readonly [number, number];
}

/** Cubre las 25 combinaciones de recencia × fm (lo prueba `rfm.spec`). */
export const RFM_SEGMENTS = [
  {
    code: 'champions',
    name: 'Campeones',
    action: 'Premiar: novedades primero, beneficios VIP',
    recency: [4, 5],
    frequencyMonetary: [4, 5],
  },
  {
    code: 'loyal',
    name: 'Leales',
    action: 'Venta cruzada, pedir reseñas y referidos',
    recency: [3, 5],
    frequencyMonetary: [3, 5],
  },
  {
    code: 'potential_loyalists',
    name: 'Potenciales leales',
    action: 'Programa de puntos, recomendaciones',
    recency: [4, 5],
    frequencyMonetary: [2, 2],
  },
  {
    code: 'new_customers',
    name: 'Nuevos',
    action: 'Bienvenida y ayuda con la primera compra',
    recency: [5, 5],
    frequencyMonetary: [1, 1],
  },
  {
    code: 'promising',
    name: 'Prometedores',
    action: 'Dar a conocer la marca, ofertas suaves',
    recency: [4, 4],
    frequencyMonetary: [1, 1],
  },
  {
    code: 'need_attention',
    name: 'Necesitan atención',
    action: 'Ofertas por tiempo limitado según su historial',
    recency: [3, 3],
    frequencyMonetary: [1, 2],
  },
  {
    code: 'cant_lose',
    name: 'No se pueden perder',
    action: 'Recuperarlos con lo mejor: contacto personal, novedades',
    recency: [1, 2],
    frequencyMonetary: [5, 5],
  },
  {
    code: 'at_risk',
    name: 'En riesgo',
    action: 'Correos personalizados para reconectar, incentivo',
    recency: [1, 2],
    frequencyMonetary: [3, 4],
  },
  {
    code: 'hibernating',
    name: 'Hibernando',
    action: 'Productos relevantes y descuentos especiales',
    recency: [2, 2],
    frequencyMonetary: [1, 2],
  },
  {
    code: 'lost',
    name: 'Perdidos',
    action: 'Recuperación con un incentivo; si no responden, no insistir',
    recency: [1, 1],
    frequencyMonetary: [1, 2],
  },
] as const satisfies readonly RfmSegmentRule[];

export type RfmSegmentCode = (typeof RFM_SEGMENTS)[number]['code'];
export const RFM_SEGMENT_CODES: readonly RfmSegmentCode[] = RFM_SEGMENTS.map((s) => s.code);

/**
 * Puntaje de 1 a 5 por posición: `rank` es el puesto ascendente con empates compartidos (como
 * `RANK()` de SQL) entre `population` clientes. El valor más bajo siempre es 1 y los empates
 * reciben el mismo puntaje (con `NTILE` dos clientes iguales podrían quedar en quintiles distintos).
 */
export function quintileScore(rank: number, population: number): number {
  if (population <= 0 || rank < 1) return 1;
  return Math.min(5, 1 + Math.floor((5 * (rank - 1)) / population));
}

/** Puntajes de una lista de valores (mayor valor, mayor puntaje). Referencia del SQL. */
export function quintileScores(values: readonly number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const rankOf = new Map<number, number>();
  sorted.forEach((value, index) => {
    if (!rankOf.has(value)) rankOf.set(value, index + 1);
  });
  return values.map((value) => quintileScore(rankOf.get(value)!, values.length));
}

/** Promedio de frecuencia y monto, redondeado hacia arriba en el medio (3 y 4 → 4). */
export const frequencyMonetaryOf = (frequency: number, monetary: number): number =>
  Math.floor((frequency + monetary + 1) / 2);

export function rfmSegmentOf(recency: number, frequency: number, monetary: number): RfmSegmentCode {
  const fm = frequencyMonetaryOf(frequency, monetary);
  const rule = RFM_SEGMENTS.find(
    (s) =>
      recency >= s.recency[0] &&
      recency <= s.recency[1] &&
      fm >= s.frequencyMonetary[0] &&
      fm <= s.frequencyMonetary[1],
  );
  // La tabla cubre todo el rango 1–5: solo un puntaje fuera de rango llega aquí.
  return rule?.code ?? 'lost';
}

export const rfmSegmentName = (code: string): string | null =>
  RFM_SEGMENTS.find((s) => s.code === code)?.name ?? null;

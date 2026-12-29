/** Motivos de reporte de una reseña (los de `ReportReviewDto`). */
export const REPORT_REASONS = {
  offensive: 'Es ofensiva o irrespetuosa',
  personal_data: 'Tiene datos personales',
  spam: 'Es publicidad o spam',
  unrelated: 'No habla del producto',
  fake: 'Parece falsa',
  other: 'Otro motivo',
} as const;

export type ReportReason = keyof typeof REPORT_REASONS;

export const FIT_LABELS = {
  small: 'Talla pequeña',
  true_to_size: 'Talla exacta',
  large: 'Talla grande',
} as const;

export const ASPECT_LABELS = { quality: 'Calidad', value: 'Precio/calidad', comfort: 'Comodidad' } as const;

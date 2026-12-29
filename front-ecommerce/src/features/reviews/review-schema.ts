import { z } from 'zod';

/** Reseña escrita desde la cuenta (crear o editar). */
export const reviewSchema = z.object({
  rating: z.int().min(1, 'Elige de 1 a 5 estrellas.').max(5),
  title: z.string().trim().max(160, 'Máximo 160 caracteres.'),
  body: z
    .string()
    .trim()
    .max(5000, 'Máximo 5000 caracteres.')
    .refine((value) => value === '' || value.length >= 20, 'Cuéntanos un poco más (al menos 20 caracteres).'),
  fit: z.enum(['small', 'true_to_size', 'large']).or(z.literal('')),
  wouldRecommend: z.enum(['yes', 'no']).or(z.literal('')),
  aspects: z.object({
    quality: z.int().min(0).max(5),
    value: z.int().min(0).max(5),
    comfort: z.int().min(0).max(5),
  }),
});

export type ReviewForm = z.input<typeof reviewSchema>;

export function reviewBody(values: z.output<typeof reviewSchema>) {
  return {
    rating: values.rating,
    title: values.title === '' ? null : values.title,
    body: values.body === '' ? null : values.body,
    fit: values.fit === '' ? null : values.fit,
    wouldRecommend: values.wouldRecommend === '' ? null : values.wouldRecommend === 'yes',
    aspects: Object.entries(values.aspects)
      .filter(([, rating]) => rating > 0)
      .map(([aspect, rating]) => ({ aspect, rating })),
  };
}

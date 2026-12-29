'use server';

import { z } from 'zod';
import { type SurveyAnswerResultDto } from '@/generated/store/model';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import { SURVEY_TOKEN } from './feedback';

const answerSchema = z.object({
  score: z.int().min(0).max(10),
  comment: z.string().trim().max(2000, 'Máximo 2000 caracteres.'),
});

/** Responde la encuesta (una sola vez); el comentario es opcional. */
export async function answerSurvey(
  token: string,
  score: number,
  comment: string,
): Promise<ActionResult<SurveyAnswerResultDto>> {
  if (!SURVEY_TOKEN.test(token)) return invalid('El enlace no es válido.');
  const parsed = answerSchema.safeParse({ score, comment });
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Elige un puntaje.');
  const result = await shopCall<SurveyAnswerResultDto>(`/store/surveys/${token}/response`, {
    method: 'POST',
    auth: 'none',
    cartToken: null,
    body: {
      score: parsed.data.score,
      ...(parsed.data.comment === '' ? {} : { comment: parsed.data.comment }),
    },
  });
  return result.ok ? ok(result.value) : failure(result.problem, { session: false });
}

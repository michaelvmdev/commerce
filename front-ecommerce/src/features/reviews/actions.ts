'use server';

import { z } from 'zod';
import { type ActionResult, failure, invalid, loginRequired, ok } from '@/lib/action-result';
import { signedIn } from '@/lib/server/cart-cookie';
import { shopCall } from '@/lib/server/shop';
import { type VoteResultDto } from '@/generated/store/model';
import { REPORT_REASONS } from './labels';

const id = z.uuid();

async function requireSession(): Promise<ActionResult<never> | null> {
  return (await signedIn()) ? null : loginRequired('Inicia sesión para participar.');
}

/** Voto «¿te fue útil?»; `null` lo quita. */
export async function voteReview(
  reviewId: string,
  helpful: boolean | null,
): Promise<ActionResult<VoteResultDto>> {
  const blocked = await requireSession();
  if (blocked !== null) return blocked;
  if (!id.safeParse(reviewId).success) return invalid('Reseña no válida.');
  const result = await shopCall<VoteResultDto>(`/store/reviews/${reviewId}/vote`, {
    method: helpful === null ? 'DELETE' : 'PUT',
    ...(helpful === null ? {} : { body: { helpful } }),
    auth: 'required',
  });
  return result.ok ? ok(result.value) : failure(result.problem);
}

const report = z
  .object({
    reason: z.enum(Object.keys(REPORT_REASONS) as [keyof typeof REPORT_REASONS]),
    details: z.string().trim().max(500).optional(),
  })
  .refine((value) => value.reason !== 'other' || (value.details ?? '').length >= 3, {
    message: 'Cuéntanos el motivo.',
  });

export async function reportReview(
  reviewId: string,
  input: { reason: string; details?: string },
): Promise<ActionResult> {
  const blocked = await requireSession();
  if (blocked !== null) return blocked;
  const parsed = report.safeParse(input);
  if (!parsed.success || !id.safeParse(reviewId).success) {
    return invalid(parsed.error?.issues[0]?.message ?? 'Revisa el motivo.');
  }
  const result = await shopCall<null>(`/store/reviews/${reviewId}/reports`, {
    method: 'POST',
    body: { reason: parsed.data.reason, ...(parsed.data.details ? { details: parsed.data.details } : {}) },
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}

const body = (min: number, max: number) => z.string().trim().min(min).max(max);

export async function askQuestion(slug: string, text: string): Promise<ActionResult> {
  const blocked = await requireSession();
  if (blocked !== null) return blocked;
  const parsed = body(10, 500).safeParse(text);
  if (!parsed.success) return invalid('La pregunta debe tener entre 10 y 500 caracteres.');
  const result = await shopCall(`/store/products/${encodeURIComponent(slug)}/questions`, {
    method: 'POST',
    body: { body: parsed.data },
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function answerQuestion(questionId: string, text: string): Promise<ActionResult> {
  const blocked = await requireSession();
  if (blocked !== null) return blocked;
  const parsed = body(2, 2000).safeParse(text);
  if (!parsed.success || !id.safeParse(questionId).success)
    return invalid('Escribe tu respuesta (2 a 2 000 caracteres).');
  const result = await shopCall(`/store/questions/${questionId}/answers`, {
    method: 'POST',
    body: { body: parsed.data },
    auth: 'required',
  });
  if (!result.ok) return failure(result.problem);
  return ok(null);
}

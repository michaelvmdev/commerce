'use server';

import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import { type CustomerReviewDto } from '@/generated/store/model';
import { reviewBody, type ReviewForm, reviewSchema } from './review-schema';

/** Reseñas y preguntas propias desde «Mi cuenta» (se publican tras la moderación). */
const id = z.uuid();

export async function writeReview(
  productId: string,
  form: ReviewForm,
): Promise<ActionResult<CustomerReviewDto>> {
  if (!id.safeParse(productId).success) return invalid('Producto no válido.');
  const parsed = reviewSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa la reseña.');
  const result = await shopCall<CustomerReviewDto>('/customers/me/reviews', {
    method: 'POST',
    auth: 'required',
    body: { productId, ...reviewBody(parsed.data) },
  });
  return result.ok ? ok(result.value) : failure(result.problem);
}

export async function editReview(
  reviewId: string,
  version: number,
  form: ReviewForm,
): Promise<ActionResult<CustomerReviewDto>> {
  if (!id.safeParse(reviewId).success || !Number.isInteger(version)) return invalid('Reseña no válida.');
  const parsed = reviewSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa la reseña.');
  const result = await shopCall<CustomerReviewDto>(`/customers/me/reviews/${reviewId}`, {
    method: 'PUT',
    auth: 'required',
    body: { version, ...reviewBody(parsed.data) },
  });
  return result.ok ? ok(result.value) : failure(result.problem);
}

export async function deleteReview(reviewId: string, version: number): Promise<ActionResult> {
  if (!id.safeParse(reviewId).success || !Number.isInteger(version)) return invalid('Reseña no válida.');
  const result = await shopCall(`/customers/me/reviews/${reviewId}?version=${version}`, {
    method: 'DELETE',
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}

export async function deleteQuestion(questionId: string, version: number): Promise<ActionResult> {
  if (!id.safeParse(questionId).success || !Number.isInteger(version)) return invalid('Pregunta no válida.');
  const result = await shopCall(`/customers/me/questions/${questionId}?version=${version}`, {
    method: 'DELETE',
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}

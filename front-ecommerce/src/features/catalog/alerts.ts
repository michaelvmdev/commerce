'use server';

import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { signedIn } from '@/lib/server/cart-cookie';
import { shopCall } from '@/lib/server/shop';
import { type SubscribeResultDto } from '@/generated/store/model';

const input = z.object({
  kind: z.enum(['back-in-stock', 'price-drop']),
  variantId: z.uuid(),
  email: z.email().max(254).optional(),
  thresholdCents: z.int().positive().optional(),
});

/** Avísame cuando vuelva o cuando baje de precio (con sesión, al correo de la cuenta). */
export async function subscribeProductAlert(raw: {
  kind: 'back-in-stock' | 'price-drop';
  variantId: string;
  email?: string;
  thresholdCents?: number;
}): Promise<ActionResult<{ status: 'created' | 'exists' }>> {
  const parsed = input.safeParse({ ...raw, email: raw.email?.trim() === '' ? undefined : raw.email?.trim() });
  if (!parsed.success) return invalid('Revisa el correo.');
  const { kind, ...body } = parsed.data;
  if (!(await signedIn()) && body.email === undefined)
    return invalid('Escribe el correo al que te avisamos.');
  const result = await shopCall<SubscribeResultDto>(`/store/product-alerts/${kind}`, {
    method: 'POST',
    body,
  });
  if (!result.ok) return failure(result.problem);
  return ok({ status: result.value.status });
}

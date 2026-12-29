'use server';

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import { type RedeemResultDto } from '@/generated/store/model';

/** Canjea puntos por un cupón personal (uno de los montos del programa). */
export async function redeemPoints(points: number): Promise<ActionResult<{ code: string }>> {
  if (!z.int().positive().max(10_000_000).safeParse(points).success)
    return invalid('Monto de canje no válido.');
  const result = await shopCall<RedeemResultDto>('/customers/me/loyalty/redemptions', {
    method: 'POST',
    auth: 'required',
    body: { points },
    idempotencyKey: randomUUID(),
  });
  return result.ok ? ok({ code: result.value.coupon.code }) : failure(result.problem);
}

/** Anula un cupón sin usar: los puntos vuelven al saldo. */
export async function cancelLoyaltyCoupon(couponId: string): Promise<ActionResult> {
  if (!z.uuid().safeParse(couponId).success) return invalid('Cupón no válido.');
  const result = await shopCall(`/customers/me/loyalty/coupons/${couponId}`, {
    method: 'DELETE',
    auth: 'required',
  });
  return result.ok ? ok(null) : failure(result.problem);
}

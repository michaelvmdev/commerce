'use server';

import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import { type OrderResponseDto, type PayOrderResponseDto } from '@/generated/store/model';
import { orderAccess } from './orders';

const payment = z.object({
  sourceId: z.string().regex(/^(tkn|ype)_[A-Za-z0-9_]{4,120}$/),
  installments: z.int().min(0).max(48).optional(),
  deviceFingerprintId: z.string().max(100).optional(),
  authentication3DS: z
    .object({
      eci: z.string().max(10),
      xid: z.string().max(200),
      cavv: z.string().max(200),
      protocolVersion: z.string().max(20),
      directoryServerTransactionId: z.string().max(200),
    })
    .optional(),
});

export type PayInput = z.input<typeof payment>;

/** Cobra el pedido con el token de Culqi. Una `Idempotency-Key` por intento (la da el navegador). */
export async function payOrder(
  orderId: string,
  input: PayInput,
  idempotencyKey: string,
): Promise<ActionResult<{ status: PayOrderResponseDto['status']; userMessage: string | null }>> {
  const parsed = payment.safeParse(input);
  if (!parsed.success || !z.uuid().safeParse(idempotencyKey).success)
    return invalid('No pudimos leer el pago. Intenta de nuevo.');
  const access = await orderAccess(orderId);
  if (access === null) return invalid('No encontramos el pedido.');
  const result = await shopCall<PayOrderResponseDto>(`/store/orders/${orderId}/payments`, {
    method: 'POST',
    body: parsed.data,
    cartToken: access.cartToken,
    idempotencyKey,
  });
  if (!result.ok) return failure(result.problem);
  return ok({ status: result.value.status, userMessage: result.value.userMessage });
}

/** Cancela un pedido aún sin pagar (libera los cupones reservados). */
export async function cancelOrder(orderId: string, reason?: string): Promise<ActionResult> {
  const access = await orderAccess(orderId);
  if (access === null) return invalid('No encontramos el pedido.');
  const trimmed = reason?.trim().slice(0, 500);
  const result = await shopCall<OrderResponseDto>(`/store/orders/${orderId}/cancel`, {
    method: 'POST',
    body: trimmed ? { reason: trimmed } : {},
    cartToken: access.cartToken,
  });
  return result.ok ? ok(null) : failure(result.problem);
}

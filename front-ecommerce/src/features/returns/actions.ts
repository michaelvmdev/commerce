'use server';

import { z } from 'zod';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import { type ReturnResponseDto } from '@/generated/store/model';

const request = z.object({
  reasonCode: z.string().regex(/^[a-z0-9_]{1,40}$/, 'Elige el motivo.'),
  items: z
    .array(z.object({ orderLineId: z.uuid(), quantity: z.int().min(1).max(999) }))
    .min(1, 'Elige al menos un producto.')
    .max(100),
  comment: z.string().trim().max(1000, 'Máximo 1000 caracteres.'),
});

export type ReturnRequest = z.input<typeof request>;

/** Solicita la devolución de lo entregado (dentro del plazo). Una clave por envío del formulario. */
export async function requestReturn(
  orderId: string,
  input: ReturnRequest,
  idempotencyKey: string,
): Promise<ActionResult<{ returnId: string; status: string }>> {
  if (!z.uuid().safeParse(orderId).success || !z.uuid().safeParse(idempotencyKey).success)
    return invalid('Recarga la página.');
  const parsed = request.safeParse(input);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa la solicitud.');
  const { comment, ...rest } = parsed.data;
  const result = await shopCall<ReturnResponseDto>(`/store/orders/${orderId}/returns`, {
    method: 'POST',
    auth: 'required',
    idempotencyKey,
    body: { ...rest, ...(comment === '' ? {} : { comment }) },
  });
  return result.ok ? ok({ returnId: result.value.id, status: result.value.status }) : failure(result.problem);
}

export async function cancelReturn(
  orderId: string,
  returnId: string,
  version: number,
): Promise<ActionResult> {
  if (
    !z.uuid().safeParse(orderId).success ||
    !z.uuid().safeParse(returnId).success ||
    !Number.isInteger(version)
  ) {
    return invalid('Devolución no válida.');
  }
  const result = await shopCall(`/store/orders/${orderId}/returns/${returnId}/cancel`, {
    method: 'POST',
    auth: 'required',
    body: { version },
  });
  return result.ok ? ok(null) : failure(result.problem);
}

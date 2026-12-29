'use server';

import { z } from 'zod';
import { type OpenedTicketDto } from '@/generated/store/model';
import { type ActionResult, failure, invalid, ok } from '@/lib/action-result';
import { shopCall } from '@/lib/server/shop';
import { GUEST_TICKET_TOKEN, replySchema, type TicketForm, ticketRequest, ticketSchema } from './schema';

const ID = z.uuid();

/** Abre la consulta. Con sesión queda en «Mis consultas»; sin ella, devuelve el enlace del invitado. */
export async function openTicket(
  form: TicketForm,
  orderId: string | null,
  idempotencyKey: string,
): Promise<ActionResult<OpenedTicketDto>> {
  const parsed = ticketSchema.safeParse(form);
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Revisa los datos.');
  if (!ID.safeParse(idempotencyKey).success) return invalid('Actualiza la página e intenta de nuevo.');
  if (orderId !== null && !ID.safeParse(orderId).success) return invalid('El pedido no es válido.');
  const result = await shopCall<OpenedTicketDto>('/store/support/tickets', {
    method: 'POST',
    auth: parsed.data.guest ? 'none' : 'optional',
    cartToken: null,
    idempotencyKey,
    body: ticketRequest(parsed.data, orderId),
  });
  return result.ok ? ok(result.value) : failure(result.problem);
}

/** Respuesta del cliente desde «Mis consultas». */
export async function replyToTicket(ticketId: string, body: string): Promise<ActionResult> {
  const parsed = replySchema.safeParse({ body });
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Escribe tu mensaje.');
  if (!ID.safeParse(ticketId).success) return invalid('La consulta no es válida.');
  const result = await shopCall(`/customers/me/support/tickets/${ticketId}/messages`, {
    method: 'POST',
    auth: 'required',
    body: parsed.data,
  });
  return result.ok ? ok(null) : failure(result.problem);
}

/** Respuesta del invitado con el enlace que recibió por correo. */
export async function replyAsGuest(token: string, body: string): Promise<ActionResult> {
  const parsed = replySchema.safeParse({ body });
  if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Escribe tu mensaje.');
  if (!GUEST_TICKET_TOKEN.test(token)) return invalid('El enlace no es válido.');
  const result = await shopCall(`/store/support/tickets/access/${token}/messages`, {
    method: 'POST',
    auth: 'none',
    cartToken: null,
    body: parsed.data,
  });
  return result.ok ? ok(null) : failure(result.problem, { session: false });
}

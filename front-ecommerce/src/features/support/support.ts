import { notFound } from 'next/navigation';
import { z } from 'zod';
import {
  type CustomerTicketDto,
  type CustomerTicketListDto,
  type OrderResponseDto,
} from '@/generated/store/model';
import { orderAccess } from '@/features/orders/orders';
import { ApiError } from '@/lib/api/problem';
import { shopFetch } from '@/lib/server/shop';
import { GUEST_TICKET_TOKEN } from './schema';

async function orNotFound<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400 || error.status === 422)) {
      notFound();
    }
    throw error;
  }
}

export function myTickets(page: number): Promise<CustomerTicketListDto> {
  return shopFetch<CustomerTicketListDto>(`/customers/me/support/tickets?page=${page}&pageSize=20`, {
    auth: 'required',
  });
}

export async function myTicket(ticketId: string): Promise<CustomerTicketDto> {
  if (!z.uuid().safeParse(ticketId).success) notFound();
  return orNotFound(() =>
    shopFetch<CustomerTicketDto>(`/customers/me/support/tickets/${ticketId}`, { auth: 'required' }),
  );
}

export async function guestTicket(token: string): Promise<CustomerTicketDto> {
  if (!GUEST_TICKET_TOKEN.test(token)) notFound();
  return orNotFound(() =>
    shopFetch<CustomerTicketDto>(`/store/support/tickets/access/${token}`, { auth: 'none', cartToken: null }),
  );
}

/** Pedido de `?pedido=` para la consulta, solo si quien la abre puede verlo (si no, se ignora). */
export async function orderForTicket(
  orderId: string | undefined,
): Promise<{ readonly id: string; readonly number: number } | null> {
  if (orderId === undefined) return null;
  const access = await orderAccess(orderId);
  if (access === null) return null;
  try {
    const order = await shopFetch<OrderResponseDto>(`/store/orders/${orderId}`, {
      cartToken: access.cartToken,
    });
    return { id: order.id, number: order.number };
  } catch (error) {
    if (error instanceof ApiError) return null;
    throw error;
  }
}

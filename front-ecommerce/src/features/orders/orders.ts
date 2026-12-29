import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { ApiError } from '@/lib/api/problem';
import { guestOrderToken, readSession } from '@/lib/server/session';
import { shopFetch } from '@/lib/server/shop';
import { type OrderResponseDto } from '@/generated/store/model';

/**
 * Credenciales para leer o pagar un pedido: con sesión, el JWT; sin sesión, el token del carrito
 * que lo creó (guardado en `sf_orders` al hacer el checkout). null si el visitante no tiene acceso.
 */
export async function orderAccess(orderId: string): Promise<{ cartToken: string | null } | null> {
  if (!z.uuid().safeParse(orderId).success) return null;
  const jar = await cookies();
  if (readSession(jar).accessToken !== null) return { cartToken: null };
  const token = guestOrderToken(jar, orderId);
  return token === null ? null : { cartToken: token };
}

/** El pedido o 404 (también si es de otra persona: el backend no distingue). */
export async function loadOrder(orderId: string): Promise<OrderResponseDto> {
  const access = await orderAccess(orderId);
  if (access === null) notFound();
  try {
    return await shopFetch<OrderResponseDto>(`/store/orders/${orderId}`, { cartToken: access.cartToken });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 401)) notFound();
    throw error;
  }
}

export const ORDER_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending_payment: 'Pendiente de pago',
  confirmed: 'Confirmado',
  completed: 'Completado',
  cancelled: 'Cancelado',
};

export const FULFILLMENT_LABELS: Readonly<Record<string, string>> = {
  unfulfilled: 'Por preparar',
  preparing: 'En preparación',
  partially_shipped: 'Enviado en parte',
  shipped: 'En camino',
  delivered: 'Entregado',
  returned: 'Devuelto',
};

export const PAYMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: 'Pendiente',
  paid: 'Pagado',
  partially_refunded: 'Reembolsado en parte',
  refunded: 'Reembolsado',
  disputed: 'En revisión',
  failed: 'Fallido',
};

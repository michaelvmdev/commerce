import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { ApiError } from '@/lib/api/problem';
import { guestOrderCredentials, readSession } from '@/lib/server/session';
import { shopFetch } from '@/lib/server/shop';
import { type OrderDocumentDto, type OrderResponseDto, type OrderShipmentDto } from '@/generated/store/model';

export interface OrderAccess {
  readonly cartToken: string | null;
  readonly orderToken: string | null;
}

/**
 * Credenciales para leer o pagar un pedido: con sesión, el JWT; sin sesión, el token del carrito
 * que lo creó o su enlace firmado (guardados en `sf_orders`). Con sesión también va el enlace si
 * se conoce: un pedido de invitado se abre con él aunque la persona haya iniciado sesión. null si
 * el visitante no tiene acceso.
 */
export async function orderAccess(orderId: string): Promise<OrderAccess | null> {
  if (!z.uuid().safeParse(orderId).success) return null;
  const jar = await cookies();
  const guest = guestOrderCredentials(jar, orderId);
  if (readSession(jar).accessToken !== null)
    return { cartToken: null, orderToken: guest?.orderToken ?? null };
  return guest;
}

/** El pedido o 404 (también si es de otra persona: el backend no distingue). */
export async function loadOrder(orderId: string): Promise<OrderResponseDto> {
  const access = await orderAccess(orderId);
  if (access === null) notFound();
  try {
    return await shopFetch<OrderResponseDto>(`/store/orders/${orderId}`, { ...access });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 401)) notFound();
    throw error;
  }
}

export interface OrderTracking {
  readonly shipments: OrderShipmentDto[];
  readonly documents: OrderDocumentDto[];
}

/** Despachos y comprobantes de un pedido pagado (con el mismo acceso que el pedido). */
export async function loadOrderTracking(order: OrderResponseDto): Promise<OrderTracking> {
  if (order.status !== 'confirmed' && order.status !== 'completed') return { shipments: [], documents: [] };
  const access = await orderAccess(order.id);
  if (access === null) return { shipments: [], documents: [] };
  const [shipments, documents] = await Promise.all([
    shopFetch<OrderShipmentDto[]>(`/store/orders/${order.id}/shipments`, { ...access }),
    shopFetch<OrderDocumentDto[]>(`/store/orders/${order.id}/documents`, { ...access }),
  ]);
  return { shipments, documents };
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

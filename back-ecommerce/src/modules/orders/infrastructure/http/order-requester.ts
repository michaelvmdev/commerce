import { Inject, Injectable } from '@nestjs/common';

import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import { type OrderRequester } from '../../application/order-commands';
import { ORDER_ACCESS_LINKS, type OrderAccessLinks } from '../../application/ports';

/** Cabecera con el enlace firmado del pedido de un invitado. */
export const ORDER_TOKEN_HEADER = 'x-order-token';

/**
 * Quién pide un pedido en la tienda: con el enlace firmado válido para ese pedido, el invitado
 * (o quien abre el enlace con su sesión, por si el pedido ya pasó a su cuenta); si no, el cliente
 * con su JWT o el invitado con el token del carrito que originó el pedido.
 */
@Injectable()
export class StoreOrderRequesters {
  constructor(@Inject(ORDER_ACCESS_LINKS) private readonly links: OrderAccessLinks) {}

  of(
    customer: VerifiedCustomer | null,
    orderId: string,
    cartToken: string | undefined,
    orderToken: string | undefined,
  ): OrderRequester {
    const signed = orderToken?.trim();
    if (signed && this.links.verify(orderId, signed)) {
      return { kind: 'guest_link', orderId, customerId: customer?.customerId ?? null };
    }
    return customer !== null
      ? { kind: 'customer', customerId: customer.customerId }
      : { kind: 'guest', cartToken: cartToken?.trim() || null };
  }
}

/** Huella de quién pide para las claves de idempotencia (nadie repite la clave de otro). */
export function requesterFingerprint(requester: OrderRequester, hash: (value: string) => string): string {
  switch (requester.kind) {
    case 'customer':
      return `customer:${requester.customerId}`;
    case 'guest_link':
      return `guest_link:${requester.orderId}`;
    case 'guest':
      return `guest:${hash(requester.cartToken ?? '')}`;
    case 'staff':
      return `staff:${requester.staffId}`;
  }
}

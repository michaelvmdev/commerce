import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';

import {
  GUEST_ORDER_LOOKUP,
  type GuestOrderLookup,
  ORDER_ACCESS_LINKS,
  type OrderAccessLinks,
} from './ports';

export class LookupGuestOrderQuery {
  constructor(
    readonly number: number,
    readonly email: string,
  ) {}
}

export interface GuestOrderAccessGrant {
  readonly orderId: string;
  /** Va en `X-Order-Token` para ver, pagar, cancelar o devolver ese pedido. */
  readonly accessToken: string;
}

/**
 * Seguimiento del pedido de un invitado (doc 05 §8): con el número y el correo del pedido entrega
 * su enlace firmado. Un número inexistente y un correo que no coincide responden igual, para no
 * revelar pedidos; el límite por IP del endpoint frena la búsqueda a ciegas. Un pedido ya vinculado
 * a una cuenta (doc 08 §1) se ve iniciando sesión.
 */
@QueryHandler(LookupGuestOrderQuery)
export class GuestOrderLookupHandler implements IQueryHandler<
  LookupGuestOrderQuery,
  Result<GuestOrderAccessGrant, DomainError>
> {
  constructor(
    @Inject(GUEST_ORDER_LOOKUP) private readonly lookup: GuestOrderLookup,
    @Inject(ORDER_ACCESS_LINKS) private readonly links: OrderAccessLinks,
  ) {}

  async execute(query: LookupGuestOrderQuery): Promise<Result<GuestOrderAccessGrant, DomainError>> {
    if (!this.links.enabled) {
      return err(
        DomainError.businessRule('orders.lookup_unavailable', 'El seguimiento de pedidos no está disponible'),
      );
    }
    const match = await this.lookup.byNumber(query.number);
    if (match === null || match.email.toLowerCase() !== query.email.trim().toLowerCase()) {
      return err(
        DomainError.notFound('orders.lookup_not_found', 'No encontramos un pedido con ese número y correo'),
      );
    }
    if (match.customerId !== null) {
      return err(
        DomainError.conflict(
          'orders.lookup_account_order',
          'Este pedido está en tu cuenta: inicia sesión con ese correo para verlo',
        ),
      );
    }
    const accessToken = this.links.token(match.id);
    if (accessToken === null) {
      return err(
        DomainError.businessRule('orders.lookup_unavailable', 'El seguimiento de pedidos no está disponible'),
      );
    }
    return ok({ orderId: match.id, accessToken });
  }
}

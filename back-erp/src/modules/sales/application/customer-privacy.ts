import { Inject, Injectable } from '@nestjs/common';
import { type IntegrationEvent } from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';

export type SalesAnonymizationResult =
  | { readonly outcome: 'applied' | 'duplicate' }
  /** Pedidos pagados en la tienda que todavía no llegaron (su `OrderPaid` sigue en camino). */
  | { readonly outcome: 'missing'; readonly missing: readonly string[] };

/**
 * Anonimiza en una transacción los pedidos de venta del e-commerce, sus despachos, devoluciones y
 * comprobantes (solo lo que no es fiscal) y a sus clientes B2C; deduplica por `eventId`.
 */
export interface SalesPrivacy {
  anonymize(input: {
    readonly eventId: string;
    readonly externalOrderIds: readonly string[];
    readonly at: Date;
  }): Promise<SalesAnonymizationResult>;
}

export const SALES_PRIVACY = Symbol('SalesPrivacy');

/**
 * `CustomerAnonymized` (derecho de cancelación atendido en la tienda, doc 08 §2.2 y doc 17 §3.10):
 * el ERP conserva lo fiscal y anonimiza lo demás. Si algún pedido aún no llegó responde conflicto
 * y la tienda reintenta. El Libro de Reclamaciones (`complaints`) se conserva por obligación legal.
 */
@Injectable()
export class CustomerPrivacyEvents implements EcommerceEventHandler {
  readonly eventTypes = ['CustomerAnonymized'] as const;

  constructor(@Inject(SALES_PRIVACY) private readonly privacy: SalesPrivacy) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType !== 'CustomerAnonymized') {
      return err(
        DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`),
      );
    }
    const result = await this.privacy.anonymize({
      eventId: event.eventId,
      externalOrderIds: event.payload.orderIds,
      at: new Date(event.payload.anonymizedAt),
    });
    if (result.outcome === 'missing') {
      return err(
        DomainError.conflict('sales.orders_not_received', 'Faltan pedidos de la tienda por recibir', {
          missing: [...result.missing],
        }),
      );
    }
    return ok(result.outcome);
  }
}

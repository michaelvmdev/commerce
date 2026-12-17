import { Inject, Injectable } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type IntegrationEvent } from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';
import { loadOrderFor, type OrderRequester } from './order-commands';
import { GUEST_ORDER_ACCESS, type GuestOrderAccess, ORDER_REPOSITORY, type OrderRepository } from './ports';

/** Comprobante electrónico del pedido emitido por el ERP (proyección de `InvoiceIssued`). */
export interface OrderDocument {
  readonly id: string;
  readonly orderId: string;
  readonly docType: 'boleta' | 'factura' | 'nota_credito' | 'nota_debito';
  readonly series: string;
  readonly number: number;
  readonly issuedAt: Date;
  readonly totalCents: number;
  readonly sunatStatus: 'accepted' | 'observed';
  readonly pdfUrl: string | null;
  readonly xmlUrl: string | null;
}

export interface OrderDocumentStore {
  /** Inserta o actualiza por id; `unknown_order` si el pedido no existe aquí. */
  record(document: OrderDocument): Promise<'applied' | 'duplicate' | 'unknown_order'>;
  forOrder(orderId: string): Promise<OrderDocument[]>;
}

export const ORDER_DOCUMENT_STORE = Symbol('OrderDocumentStore');

/**
 * `InvoiceIssued` del ERP: guarda la boleta, factura o nota de crédito en el pedido para que el
 * cliente y atención al cliente la vean. Idempotente (mismo id y estado = `duplicate`).
 */
@Injectable()
export class OrderDocumentEvents implements ErpEventHandler {
  readonly eventTypes = ['InvoiceIssued'] as const;

  constructor(@Inject(ORDER_DOCUMENT_STORE) private readonly documents: OrderDocumentStore) {}

  async handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>> {
    if (event.eventType !== 'InvoiceIssued') {
      return err(
        DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`),
      );
    }
    const p = event.payload;
    const outcome = await this.documents.record({
      id: p.invoiceId,
      orderId: p.orderId,
      docType: p.docType,
      series: p.series,
      number: p.number,
      issuedAt: new Date(p.issuedAt),
      totalCents: p.totalCents,
      sunatStatus: p.sunatStatus,
      pdfUrl: p.pdfUrl,
      xmlUrl: p.xmlUrl,
    });
    return ok(outcome === 'unknown_order' ? 'stale' : outcome);
  }
}

export class GetOrderDocumentsQuery {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
  ) {}
}

/** Comprobantes de un pedido, con las mismas reglas de acceso que el pedido. */
@QueryHandler(GetOrderDocumentsQuery)
export class GetOrderDocumentsHandler implements IQueryHandler<
  GetOrderDocumentsQuery,
  Result<OrderDocument[], DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(ORDER_DOCUMENT_STORE) private readonly documents: OrderDocumentStore,
  ) {}

  async execute({
    orderId,
    requester,
  }: GetOrderDocumentsQuery): Promise<Result<OrderDocument[], DomainError>> {
    const order = await loadOrderFor(this.orders, this.guests, orderId, requester);
    return order.ok ? ok(await this.documents.forOrder(orderId)) : order;
  }
}

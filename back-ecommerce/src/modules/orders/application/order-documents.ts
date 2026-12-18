import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventsHandler, type IEventHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type IntegrationEvent } from '@commerce/contracts';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';
import { NotificationSentLater } from '../../../shared/application/notifications';
import { CLOCK } from '../../../shared/application/tokens';
import { loadOrderFor, type OrderRequester } from './order-commands';
import { type OrderDocument } from '../domain/order-document';
import { INVOICE_EMAIL_SOURCE, OrderNotifications } from './order-notifications';

export { type OrderDocument } from '../domain/order-document';
import { GUEST_ORDER_ACCESS, type GuestOrderAccess, ORDER_REPOSITORY, type OrderRepository } from './ports';

export interface OrderDocumentStore {
  /** Inserta o actualiza por id; `unknown_order` si el pedido no existe aquí. */
  record(document: OrderDocument): Promise<'applied' | 'duplicate' | 'unknown_order'>;
  forOrder(orderId: string): Promise<OrderDocument[]>;
  /** Anota que el correo con el comprobante salió (solo la primera vez). */
  markEmailed(documentId: string, at: Date): Promise<void>;
}

export const ORDER_DOCUMENT_STORE = Symbol('OrderDocumentStore');

/**
 * `InvoiceIssued` del ERP: guarda la boleta, factura o nota de crédito en el pedido para que el
 * cliente y atención al cliente la vean, y se la envía al cliente por correo (`invoice_issued`).
 * Idempotente (mismo id y estado = `duplicate`).
 */
@Injectable()
export class OrderDocumentEvents implements ErpEventHandler {
  readonly eventTypes = ['InvoiceIssued'] as const;

  constructor(
    @Inject(ORDER_DOCUMENT_STORE) private readonly documents: OrderDocumentStore,
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: OrderNotifications,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>> {
    if (event.eventType !== 'InvoiceIssued') {
      return err(
        DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`),
      );
    }
    const p = event.payload;
    const document: OrderDocument = {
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
    };
    const outcome = await this.documents.record(document);
    if (outcome === 'unknown_order') return ok('stale');
    if (outcome === 'applied') await this.email(document);
    return ok(outcome);
  }

  /** Correo al cliente (idempotente por comprobante: una actualización del estado no lo repite). */
  private async email(document: OrderDocument): Promise<void> {
    const order = await this.orders.findById(document.orderId);
    if (order === null) return;
    const sent = await this.notifications.invoiceIssued(order, document);
    if (sent.status === 'sent') await this.documents.markEmailed(document.id, this.clock.now());
  }
}

/** El correo del comprobante salió en un reintento o un reenvío: se anota en el comprobante. */
@EventsHandler(NotificationSentLater)
export class OrderDocumentEmailSentLaterHandler implements IEventHandler<NotificationSentLater> {
  private readonly logger = new Logger(OrderDocumentEmailSentLaterHandler.name);

  constructor(@Inject(ORDER_DOCUMENT_STORE) private readonly documents: OrderDocumentStore) {}

  async handle(event: NotificationSentLater): Promise<void> {
    if (event.source?.type !== INVOICE_EMAIL_SOURCE || event.source.id === null) return;
    try {
      await this.documents.markEmailed(event.source.id, event.sentAt);
    } catch (error) {
      this.logger.warn({ err: error, documentId: event.source.id }, 'No se anotó el envío del comprobante');
    }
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

import { Inject, Injectable } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type IntegrationEvent } from '@commerce/contracts';
import { ConcurrencyConflictError, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';
import { type Order } from '../domain/order';
import { fulfillmentFromShipments, type OrderShipment } from '../domain/order-shipments';
import { loadOrderFor, type OrderRequester } from './order-commands';
import { OrderNotifications } from './order-notifications';
import { GUEST_ORDER_ACCESS, type GuestOrderAccess, ORDER_REPOSITORY, type OrderRepository } from './ports';

export interface OrderShipmentStore {
  forOrder(orderId: string): Promise<OrderShipment[]>;
  /**
   * En una transacción: guarda la foto del despacho si es más nueva que la guardada y, si se
   * indica, el pedido con la versión leída (`ConcurrencyConflictError` si cambió). false si ya
   * había una foto igual o más nueva (otro proceso se adelantó): no guarda nada.
   */
  save(
    shipment: OrderShipment,
    order: { readonly order: Order; readonly expectedVersion: number } | null,
  ): Promise<boolean>;
}

export const ORDER_SHIPMENT_STORE = Symbol('OrderShipmentStore');

/**
 * `ShipmentDispatched` / `ShipmentDelivered` del ERP: guarda la foto del despacho, deriva el
 * estado de preparación del pedido (con su hito en el historial) y avisa al cliente por correo
 * («Tu pedido está en camino», «Tu pedido fue entregado»). Tolera repetidos y desorden: una foto
 * con versión igual es `duplicate` y una menor, `stale`.
 */
@Injectable()
export class OrderShipmentEvents implements ErpEventHandler {
  readonly eventTypes = ['ShipmentDispatched', 'ShipmentDelivered'] as const;

  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(ORDER_SHIPMENT_STORE) private readonly shipments: OrderShipmentStore,
    private readonly notifications: OrderNotifications,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>> {
    if (event.eventType !== 'ShipmentDispatched' && event.eventType !== 'ShipmentDelivered') {
      return err(
        DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`),
      );
    }
    const p = event.payload;
    const incoming: OrderShipment = {
      id: p.shipmentId,
      orderId: p.orderId,
      number: p.shipmentNumber,
      status: p.status,
      carrier: p.carrier,
      trackingNumber: p.trackingNumber,
      trackingUrl: p.trackingUrl,
      dispatchedAt: new Date(p.dispatchedAt),
      deliveredAt: p.deliveredAt === null ? null : new Date(p.deliveredAt),
      receivedBy: p.receivedBy,
      estimatedFrom: p.estimatedFrom,
      estimatedTo: p.estimatedTo,
      items: p.items,
      version: p.version,
    };
    const order = await this.orders.findById(incoming.orderId);
    if (order === null) return ok('stale');
    const known = await this.shipments.forOrder(order.id);
    const previous = known.find((shipment) => shipment.id === incoming.id) ?? null;
    if (previous !== null && previous.version >= incoming.version) {
      return ok(previous.version === incoming.version ? 'duplicate' : 'stale');
    }

    const all = [...known.filter((shipment) => shipment.id !== incoming.id), incoming];
    const expectedVersion = order.version;
    const status = fulfillmentFromShipments(order.snapshot().lines, all);
    const changed =
      status !== null && order.updateFulfillment(status, incoming.deliveredAt ?? incoming.dispatchedAt);
    try {
      const saved = await this.shipments.save(incoming, changed ? { order, expectedVersion } : null);
      if (!saved) return ok('stale');
    } catch (error) {
      if (!(error instanceof ConcurrencyConflictError)) throw error;
      return err(
        DomainError.conflict(
          'orders.concurrent_update',
          'El pedido cambió mientras se registraba el despacho',
        ),
      );
    }

    const partial = order.fulfillmentStatus === 'partially_shipped';
    if (previous === null && incoming.status === 'dispatched') {
      await this.notifications.shipped(order, incoming, partial);
    }
    if (incoming.status === 'delivered' && previous?.status !== 'delivered') {
      await this.notifications.delivered(order, incoming, partial);
    }
    return ok('applied');
  }
}

export class GetOrderShipmentsQuery {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
  ) {}
}

/** Despachos de un pedido, con las mismas reglas de acceso que el pedido. */
@QueryHandler(GetOrderShipmentsQuery)
export class GetOrderShipmentsHandler implements IQueryHandler<
  GetOrderShipmentsQuery,
  Result<OrderShipment[], DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(ORDER_SHIPMENT_STORE) private readonly shipments: OrderShipmentStore,
  ) {}

  async execute({
    orderId,
    requester,
  }: GetOrderShipmentsQuery): Promise<Result<OrderShipment[], DomainError>> {
    const order = await loadOrderFor(this.orders, this.guests, orderId, requester);
    return order.ok ? ok(await this.shipments.forOrder(orderId)) : order;
  }
}

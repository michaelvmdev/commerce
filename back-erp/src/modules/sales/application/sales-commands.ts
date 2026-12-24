import { Inject, Injectable, Logger } from '@nestjs/common';
import { CommandBus, CommandHandler, EventBus, type ICommandHandler } from '@nestjs/cqrs';
import { type IntegrationEvent } from '@commerce/contracts';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { AllocateOrderStockCommand } from '../../inventory/application/reservation-commands';
import { type AllocationOutcome } from '../../inventory/domain/repositories';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../domain/repositories';
import { SalesOrder } from '../domain/sales-order';
import { type DispatchedShipment, SALES_FULFILLMENT, type SalesFulfillment } from './ports';

export interface AllocationSummary {
  /** Líneas que siguen sin almacén con stock (las demás ya lo tienen). */
  readonly pendingLines: number;
  readonly status: SalesOrder['status'];
  readonly version: number;
}

/**
 * Pide a inventario almacén para las líneas pendientes (doc 13 §7.1) y lo anota en el pedido.
 * true si cambió algo.
 */
export async function allocate(
  order: SalesOrder,
  commandBus: CommandBus,
  repository: SalesOrderRepository,
): Promise<boolean> {
  const pending = order.pendingAllocation();
  if (pending.length === 0) return false;
  const s = order.snapshot();
  const outcome: AllocationOutcome = await commandBus.execute(
    new AllocateOrderStockCommand(
      s.externalReference,
      pending.map((line) => ({
        orderLineId: line.externalLineId,
        salesOrderLineId: line.id,
        variantId: line.variantId,
        quantity: line.quantity,
      })),
      s.shipTo.ubigeoCode,
      s.channel === 'b2b' ? 'b2b' : 'ecommerce',
    ),
  );
  const version = order.version;
  if (!order.applyAllocation(outcome.allocated)) return outcome.changed;
  await repository.save(order, version);
  return true;
}

// ─── Eventos del e-commerce ─────────────────────────────────────────────────

/**
 * `OrderPaid` crea el pedido de venta (`WEB-<número>`, aprobado) con su cliente y lo abastece
 * desde un almacén; si ya existía, reintenta lo que quedó sin almacén. `OrderCancelled` lo anula
 * si no se despachó nada (si ya salió: 409 `sales.order_already_shipped`, el evento queda en el
 * outbox del e-commerce para gestionarlo como devolución). Corre **antes** que el consumidor de
 * inventario: así la cancelación de algo despachado no libera stock.
 */
@Injectable()
export class SalesOrderEvents implements EcommerceEventHandler {
  readonly eventTypes = ['OrderPaid', 'OrderCancelled'] as const;
  private readonly logger = new Logger(SalesOrderEvents.name);

  constructor(
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly commandBus: CommandBus,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType === 'OrderPaid') return this.paid(event.payload);
    if (event.eventType === 'OrderCancelled') return this.cancelled(event.payload);
    return err(DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`));
  }

  private async paid(
    payload: Extract<IntegrationEvent, { eventType: 'OrderPaid' }>['payload'],
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    let order = await this.orders.findByExternal('ecommerce', payload.orderId);
    let created = false;
    if (order === null) {
      const built = SalesOrder.fromEcommerce({
        id: this.ids.next(),
        lineIds: payload.lines.map(() => this.ids.next()),
        order: payload,
      });
      if (!built.ok) return built;
      created = await this.orders.create(built.value);
      order = created ? built.value : await this.orders.findByExternal('ecommerce', payload.orderId);
      if (order === null) throw new Error(`No se encontró el pedido de venta ${payload.orderId}`);
    }
    const allocated = await allocate(order, this.commandBus, this.orders);
    const pending = order.pendingAllocation().length;
    if (pending > 0) {
      this.logger.warn(`Pedido ${order.snapshot().number}: ${pending} línea(s) sin stock en ningún almacén`);
    }
    return ok(created || allocated ? 'applied' : 'duplicate');
  }

  private async cancelled(
    payload: Extract<IntegrationEvent, { eventType: 'OrderCancelled' }>['payload'],
  ): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const order = await this.orders.findByExternal('ecommerce', payload.orderId);
    if (order === null) {
      // Un pedido pagado debió llegar antes con OrderPaid: se reintenta. Sin pago no hay venta.
      return payload.wasPaid
        ? err(DomainError.conflict('sales.order_not_received', 'Aún no llega el pago de este pedido'))
        : ok('stale');
    }
    const version = order.version;
    const cancelled = order.cancel(payload.reason, new Date(payload.cancelledAt));
    if (!cancelled.ok) return cancelled;
    if (!cancelled.value) return ok('duplicate');
    await this.orders.save(order, version);
    return ok('applied');
  }
}

// ─── Comandos del backoffice ────────────────────────────────────────────────

const notFound = () => err(DomainError.notFound('sales.order_not_found', 'El pedido de venta no existe'));

export class AllocateSalesOrderCommand {
  constructor(readonly orderId: string) {}
}

/** Reintento manual de la asignación a almacén (p. ej. tras recibir stock). */
@CommandHandler(AllocateSalesOrderCommand)
export class AllocateSalesOrderHandler implements ICommandHandler<
  AllocateSalesOrderCommand,
  Result<AllocationSummary, DomainError>
> {
  constructor(
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly commandBus: CommandBus,
  ) {}

  async execute({ orderId }: AllocateSalesOrderCommand): Promise<Result<AllocationSummary, DomainError>> {
    const order = await this.orders.findById(orderId);
    if (order === null) return notFound();
    if (order.status === 'cancelled' || order.status === 'rejected') {
      return err(DomainError.conflict('sales.order_cancelled', 'El pedido está anulado'));
    }
    await allocate(order, this.commandBus, this.orders);
    return ok({
      pendingLines: order.pendingAllocation().length,
      status: order.status,
      version: order.version,
    });
  }
}

export class DispatchSalesOrderCommand {
  constructor(
    readonly orderId: string,
    readonly version: number,
    readonly warehouseId: string | null,
    readonly trackingNumber: string | null,
    readonly staff: AuthenticatedStaff,
    readonly carrierId: string | null = null,
    readonly trackingUrl: string | null = null,
  ) {}
}

/**
 * Despacho de un pedido de venta directa (evento interno, EventBus): `billing` emite su factura
 * —una por despacho, al contado o al crédito— y con ella nace la cuenta por cobrar al cliente.
 */
export class B2bShipmentDispatched {
  constructor(readonly shipmentId: string) {}
}

/** Despacho manual desde el almacén: salida por venta + registro del despacho. */
@CommandHandler(DispatchSalesOrderCommand)
export class DispatchSalesOrderHandler implements ICommandHandler<
  DispatchSalesOrderCommand,
  Result<DispatchedShipment, DomainError>
> {
  constructor(
    @Inject(SALES_FULFILLMENT) private readonly fulfillment: SalesFulfillment,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly events: EventBus,
  ) {}

  async execute(command: DispatchSalesOrderCommand): Promise<Result<DispatchedShipment, DomainError>> {
    const tracking = command.trackingNumber?.trim() ?? '';
    const url = command.trackingUrl?.trim() ?? '';
    const dispatched = await this.fulfillment.dispatch({
      orderId: command.orderId,
      expectedVersion: command.version,
      warehouseId: command.warehouseId,
      carrierId: command.carrierId,
      trackingNumber: tracking.length > 0 ? tracking : null,
      trackingUrl: url.length > 0 ? url : null,
      staff: { userId: command.staff.userId, name: command.staff.name },
      now: this.clock.now(),
    });
    if (dispatched.ok && dispatched.value.channel === 'b2b') {
      this.events.publish(new B2bShipmentDispatched(dispatched.value.shipmentId));
    }
    return dispatched;
  }
}

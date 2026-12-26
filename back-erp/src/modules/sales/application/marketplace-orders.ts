import { Inject } from '@nestjs/common';
import { CommandBus, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { ReleaseOrderStockCommand } from '../../inventory/application/reservation-commands';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../domain/repositories';
import {
  type MarketplaceOrderInput,
  marketplaceReference,
  SalesOrder,
  type SalesOrderStatus,
} from '../domain/sales-order';
import { allocate } from './sales-commands';

export interface MarketplaceSalesOrderRef {
  readonly salesOrderId: string;
  readonly number: string;
  readonly status: SalesOrderStatus;
  /** Líneas aún sin almacén (sin stock en ninguno que venda en línea). */
  readonly pendingLines: number;
  /** false: ya existía (reintento). */
  readonly created: boolean;
}

/** Crea (o retoma) el pedido de venta de un pedido de marketplace y pide su almacén (doc 18 §5.2). */
export class CreateMarketplaceSalesOrderCommand {
  constructor(readonly order: MarketplaceOrderInput) {}
}

@CommandHandler(CreateMarketplaceSalesOrderCommand)
export class CreateMarketplaceSalesOrderHandler implements ICommandHandler<
  CreateMarketplaceSalesOrderCommand,
  Result<MarketplaceSalesOrderRef, DomainError>
> {
  constructor(
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly commandBus: CommandBus,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    order: input,
  }: CreateMarketplaceSalesOrderCommand): Promise<Result<MarketplaceSalesOrderRef, DomainError>> {
    const reference = marketplaceReference(input.accountCode, input.externalOrderId);
    let order = await this.orders.findByExternal('marketplace', reference);
    let created = false;
    if (order === null) {
      const built = SalesOrder.fromMarketplace({
        id: this.ids.next(),
        lineIds: input.lines.map(() => this.ids.next()),
        order: input,
      });
      if (!built.ok) return built;
      created = await this.orders.create(built.value);
      order = created ? built.value : await this.orders.findByExternal('marketplace', reference);
      if (order === null) throw new Error(`No se encontró el pedido de venta ${reference}`);
    }
    if (order.status !== 'cancelled') await allocate(order, this.commandBus, this.orders);
    const s = order.snapshot();
    return ok({
      salesOrderId: s.id,
      number: s.number,
      status: s.status,
      pendingLines: order.pendingAllocation().length,
      created,
    });
  }
}

/**
 * El marketplace canceló el pedido: se anula el pedido de venta si no salió nada y se liberan sus
 * reservas. Ya despachado → 409 `sales.order_already_shipped` (se atiende a mano, doc 18 §5.3).
 * `cancelled: false` si ya estaba anulado.
 */
export class CancelMarketplaceSalesOrderCommand {
  constructor(
    readonly salesOrderId: string,
    readonly reason: string,
  ) {}
}

@CommandHandler(CancelMarketplaceSalesOrderCommand)
export class CancelMarketplaceSalesOrderHandler implements ICommandHandler<
  CancelMarketplaceSalesOrderCommand,
  Result<{ cancelled: boolean }, DomainError>
> {
  constructor(
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    command: CancelMarketplaceSalesOrderCommand,
  ): Promise<Result<{ cancelled: boolean }, DomainError>> {
    const order = await this.orders.findById(command.salesOrderId);
    if (order === null || order.snapshot().channel !== 'marketplace') {
      return err(DomainError.notFound('sales.order_not_found', 'El pedido de venta no existe'));
    }
    const version = order.version;
    const cancelled = order.cancel(command.reason, this.clock.now());
    if (!cancelled.ok) return cancelled;
    if (cancelled.value) await this.orders.save(order, version);
    // También si ya estaba anulado: una liberación anterior pudo quedar a medias.
    await this.commandBus.execute(
      new ReleaseOrderStockCommand(order.snapshot().externalReference, command.reason, 'marketplace'),
    );
    return ok({ cancelled: cancelled.value });
  }
}

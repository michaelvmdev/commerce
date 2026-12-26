import { Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  type IntegrationEvent,
  type ReserveStockRequest,
  type ReserveStockResponse,
} from '@commerce/contracts';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import { CLOCK } from '../../../shared/application/tokens';
import {
  type AllocationLineInput,
  type AllocationOutcome,
  RESERVATION_STORE,
  type ReservationChannel,
  type ReservationStore,
} from '../domain/repositories';

// ─── Reserva síncrona (única llamada entre sistemas, doc 17 §3.4) ───────────

export class ReserveStockCommand {
  constructor(readonly request: ReserveStockRequest) {}
}

/**
 * El e-commerce reserva **antes de cobrar**: o se reservan todas las líneas del pedido o ninguna
 * (`insufficient_stock` con lo disponible por SKU). Idempotente por pedido y línea.
 */
@CommandHandler(ReserveStockCommand)
export class ReserveStockHandler implements ICommandHandler<
  ReserveStockCommand,
  Result<ReserveStockResponse, DomainError>
> {
  constructor(
    @Inject(RESERVATION_STORE) private readonly store: ReservationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ request }: ReserveStockCommand): Promise<Result<ReserveStockResponse, DomainError>> {
    const outcome = await this.store.reserve({
      orderId: request.orderId,
      channel: request.channel,
      lines: request.lines,
      now: this.clock.now(),
    });
    if (!outcome.ok) return outcome;
    const value = outcome.value;
    if (value.kind === 'insufficient_stock')
      return ok({ status: 'insufficient_stock', lines: [...value.lines] });
    const byLine = new Map(value.lines.map((line) => [line.orderLineId, line.id]));
    const reservations = request.lines.map((line) => {
      const reservationId = byLine.get(line.orderLineId);
      if (reservationId === undefined) throw new Error(`Falta la reserva de la línea ${line.orderLineId}`);
      return { orderLineId: line.orderLineId, reservationId };
    });
    return ok({ status: 'reserved', expiresAt: value.expiresAt.toISOString(), reservations });
  }
}

export class ExpireReservationsCommand {
  constructor(readonly limit = 500) {}
}

/** Barrido de reservas de red vencidas (Vercel Cron): devuelven su stock a la tienda. */
@CommandHandler(ExpireReservationsCommand)
export class ExpireReservationsHandler implements ICommandHandler<
  ExpireReservationsCommand,
  { expired: number }
> {
  constructor(
    @Inject(RESERVATION_STORE) private readonly store: ReservationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ limit }: ExpireReservationsCommand): Promise<{ expired: number }> {
    return { expired: await this.store.expireDue(this.clock.now(), limit) };
  }
}

// ─── Asignación a almacén (la pide `sales` al crear el pedido de venta) ──────

export class AllocateOrderStockCommand {
  constructor(
    /** Pedido del e-commerce (`external_order_id` de las reservas). */
    readonly orderId: string,
    readonly lines: readonly AllocationLineInput[],
    /** Ubigeo de entrega: decide la cercanía (doc 13 §7.1). */
    readonly destinationUbigeo: string | null,
    /**
     * `b2b`: pedido de venta directa (`orderId` = id de la cotización), desde cualquier almacén activo;
     * `marketplace`: pedido de un marketplace (`<código>:<id>`), como la tienda.
     */
    readonly channel: ReservationChannel = 'ecommerce',
  ) {}
}

/**
 * Libera las reservas de un pedido B2B o de marketplace anulado (las del e-commerce las libera
 * `OrderCancelled`).
 */
export class ReleaseOrderStockCommand {
  constructor(
    readonly orderId: string,
    readonly reason: string,
    readonly channel: ReservationChannel,
  ) {}
}

@CommandHandler(ReleaseOrderStockCommand)
export class ReleaseOrderStockHandler implements ICommandHandler<ReleaseOrderStockCommand, boolean> {
  constructor(
    @Inject(RESERVATION_STORE) private readonly store: ReservationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(command: ReleaseOrderStockCommand): Promise<boolean> {
    return this.store.release(command.orderId, command.reason, this.clock.now(), command.channel);
  }
}

/** Elige el almacén de cada línea de un pedido pagado y pasa su reserva a ese almacén. */
@CommandHandler(AllocateOrderStockCommand)
export class AllocateOrderStockHandler implements ICommandHandler<
  AllocateOrderStockCommand,
  AllocationOutcome
> {
  constructor(
    @Inject(RESERVATION_STORE) private readonly store: ReservationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: AllocateOrderStockCommand): Promise<AllocationOutcome> {
    if (command.lines.length === 0) return { allocated: [], pending: [], changed: false };
    return this.store.allocate({
      orderId: command.orderId,
      lines: command.lines,
      destinationUbigeo: command.destinationUbigeo,
      now: this.clock.now(),
      channel: command.channel,
    });
  }
}

// ─── Eventos del e-commerce: pago y cancelación del pedido ──────────────────

/**
 * `OrderPaid` confirma las reservas del pedido (si una venció y ya no hay stock, queda registrada
 * como faltante para que `sales` la resuelva); `OrderCancelled` las libera. Repetidos = `duplicate`.
 */
@Injectable()
export class InventoryOrderEvents implements EcommerceEventHandler {
  readonly eventTypes = ['OrderPaid', 'OrderCancelled'] as const;
  private readonly logger = new Logger(InventoryOrderEvents.name);

  constructor(
    @Inject(RESERVATION_STORE) private readonly store: ReservationStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const now = this.clock.now();
    if (event.eventType === 'OrderPaid') {
      const outcome = await this.store.confirm(event.payload.orderId, now);
      if (outcome.kind === 'nothing_to_do') return ok('duplicate');
      if (outcome.shortages.length > 0) {
        this.logger.warn(
          `Pedido ${event.payload.orderNumber} pagado sin stock reservado: ${JSON.stringify(outcome.shortages)}`,
        );
      }
      return ok('applied');
    }
    if (event.eventType === 'OrderCancelled') {
      return ok(
        (await this.store.release(event.payload.orderId, event.payload.reason, now))
          ? 'applied'
          : 'duplicate',
      );
    }
    return err(DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`));
  }
}

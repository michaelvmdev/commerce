import { Inject, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, ConcurrencyConflictError, DomainError, err, ok, type Result } from '@commerce/kernel';

import { IDEMPOTENCY_STORE, type IdempotencyStore } from '../../../shared/application/idempotency';
import { CLOCK } from '../../../shared/application/tokens';
import { type Actor, type Order, type OrderProps, type OrderStatus } from '../domain/order';
import { OrderNotifications } from './order-notifications';
import {
  GUEST_ORDER_ACCESS,
  type GuestOrderAccess,
  ORDER_QUERIES,
  ORDER_REPOSITORY,
  type OrderQueries,
  type OrderRepository,
  type OrderSummary,
} from './ports';

/** Quién pide ver o cambiar un pedido. */
export type OrderRequester =
  | { readonly kind: 'customer'; readonly customerId: string }
  /** Invitado: con el token del carrito que originó el pedido (`X-Cart-Token`). */
  | { readonly kind: 'guest'; readonly cartToken: string | null }
  | { readonly kind: 'staff'; readonly staffId: string };

const notFound = () => err(DomainError.notFound('orders.not_found', 'No encontramos ese pedido'));

/** Carga el pedido si quien pide puede verlo (si no, «no existe»: no revelar pedidos ajenos). */
export async function loadOrderFor(
  orders: OrderRepository,
  guests: GuestOrderAccess,
  orderId: string,
  requester: OrderRequester,
): Promise<Result<Order, DomainError>> {
  const order = await orders.findById(orderId);
  if (order === null) return notFound();
  switch (requester.kind) {
    case 'staff':
      return ok(order);
    case 'customer':
      return order.belongsTo(requester.customerId) ? ok(order) : notFound();
    case 'guest': {
      if (requester.cartToken === null || order.cartId === null || order.customerId !== null)
        return notFound();
      const cartId = await guests.cartIdForToken(requester.cartToken);
      return cartId === order.cartId ? ok(order) : notFound();
    }
  }
}

export function actorOf(requester: OrderRequester): Actor {
  switch (requester.kind) {
    case 'customer':
      return { type: 'customer', id: requester.customerId };
    case 'guest':
      return { type: 'customer', id: null };
    case 'staff':
      return { type: 'staff', id: requester.staffId };
  }
}

// ─── Consultas ────────────────────────────────────────────────────────────────

export class GetOrderQuery {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
  ) {}
}

@QueryHandler(GetOrderQuery)
export class GetOrderHandler implements IQueryHandler<GetOrderQuery, Result<OrderProps, DomainError>> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
  ) {}

  async execute({ orderId, requester }: GetOrderQuery): Promise<Result<OrderProps, DomainError>> {
    const order = await loadOrderFor(this.orders, this.guests, orderId, requester);
    return order.ok ? ok(order.value.snapshot()) : order;
  }
}

export class ListOrdersQuery {
  constructor(
    /** Solo los de este cliente (tienda); null = todos (backoffice). */
    readonly customerId: string | null,
    readonly status: OrderStatus | null,
    readonly text: string | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListOrdersQuery)
export class ListOrdersHandler implements IQueryHandler<
  ListOrdersQuery,
  { items: OrderSummary[]; total: number }
> {
  constructor(@Inject(ORDER_QUERIES) private readonly queries: OrderQueries) {}

  execute(query: ListOrdersQuery): Promise<{ items: OrderSummary[]; total: number }> {
    return this.queries.list({
      customerId: query.customerId,
      status: query.status,
      text: query.text?.trim() || null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }
}

// ─── Cancelar ─────────────────────────────────────────────────────────────────

export class CancelOrderCommand {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
    /** Obligatorio para el personal; el cliente puede omitirlo. */
    readonly reason: string | null,
    /** La que vio el personal (409 si cambió); la tienda no la envía. */
    readonly expectedVersion: number | null,
  ) {}
}

/**
 * Cancela un pedido **pendiente de pago** (doc 05 §4): el cliente, el invitado con su token o el
 * personal (`ecommerce:orders.manage`). Libera los canjes reservados. Cancelar uno pagado requiere
 * reembolso y llegará con `payments`.
 */
@CommandHandler(CancelOrderCommand)
export class CancelOrderHandler implements ICommandHandler<
  CancelOrderCommand,
  Result<OrderProps, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: OrderNotifications,
  ) {}

  async execute(cmd: CancelOrderCommand): Promise<Result<OrderProps, DomainError>> {
    const loaded = await loadOrderFor(this.orders, this.guests, cmd.orderId, cmd.requester);
    if (!loaded.ok) return loaded;
    const order = loaded.value;
    if (cmd.expectedVersion !== null && cmd.expectedVersion !== order.version) {
      return err(
        DomainError.conflict('orders.version_mismatch', 'El pedido cambió: vuelve a cargarlo', {
          currentVersion: order.version,
        }),
      );
    }
    const reason = cmd.reason?.trim() || (cmd.requester.kind === 'staff' ? '' : 'Cancelado por el cliente');
    const version = order.version;
    const cancelled = order.cancel({ actor: actorOf(cmd.requester), reason, now: this.clock.now() });
    if (!cancelled.ok) return cancelled;
    try {
      await this.orders.save(order, version);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) {
        return err(DomainError.conflict('orders.version_mismatch', 'El pedido cambió: vuelve a cargarlo'));
      }
      throw error;
    }
    await this.notifications.cancelled(order);
    return ok({ ...order.snapshot(), version: version + 1 });
  }
}

// ─── Vencer pedidos impagos (Vercel Cron) ─────────────────────────────────────

export class ExpireOrdersCommand {
  constructor(readonly limit = 200) {}
}

export interface ExpireOrdersResult {
  readonly expired: number;
  readonly purgedIdempotencyKeys: number;
}

/**
 * Cancela los pedidos cuyo plazo de pago venció y libera sus canjes (doc 04 §3); de paso purga
 * las claves de idempotencia vencidas. Un pedido que se pagó o cambió entre tanto se salta.
 */
@CommandHandler(ExpireOrdersCommand)
export class ExpireOrdersHandler implements ICommandHandler<ExpireOrdersCommand, ExpireOrdersResult> {
  private readonly logger = new Logger(ExpireOrdersHandler.name);

  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(IDEMPOTENCY_STORE) private readonly idempotency: IdempotencyStore,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: OrderNotifications,
  ) {}

  async execute({ limit }: ExpireOrdersCommand): Promise<ExpireOrdersResult> {
    const now = this.clock.now();
    let expired = 0;
    for (const id of await this.orders.dueForExpiry(now, limit)) {
      const order = await this.orders.findById(id);
      if (order === null) continue;
      const version = order.version;
      if (!order.expire(now).ok) continue;
      try {
        await this.orders.save(order, version);
        expired += 1;
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError)) throw error;
        this.logger.warn(
          { orderId: id },
          'Pedido modificado mientras vencía: se reintenta en la próxima pasada',
        );
        continue;
      }
      await this.notifications.cancelled(order);
    }
    return { expired, purgedIdempotencyKeys: await this.idempotency.purgeExpired(now) };
  }
}

import { Inject, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, ConcurrencyConflictError, DomainError, err, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { IDEMPOTENCY_STORE, type IdempotencyStore } from '../../../shared/application/idempotency';
import { STORE_POLICIES, type StorePolicies } from '../../../shared/application/store-policies';
import { CLOCK } from '../../../shared/application/tokens';
import { type Actor, type Order, type OrderProps, type OrderStatus } from '../domain/order';
import { returnWindowClosed } from '../domain/order-completion';
import { OrderNotifications } from './order-notifications';
import {
  GUEST_ORDER_ACCESS,
  type GuestOrderAccess,
  ORDER_COMPLETION_CANDIDATES,
  type OrderCompletionCandidates,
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
  /**
   * Con el enlace firmado del pedido (`X-Order-Token`), ya verificado en el borde para `orderId`.
   * Sirve mientras el pedido sea de invitado o de la cuenta de quien lo abre (si ya se vinculó).
   */
  | { readonly kind: 'guest_link'; readonly orderId: string; readonly customerId: string | null }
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
    case 'guest_link':
      return requester.orderId === order.id &&
        (order.customerId === null || order.customerId === requester.customerId)
        ? ok(order)
        : notFound();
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
    case 'guest_link':
      return { type: 'customer', id: requester.customerId };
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

// ─── Cerrar pedidos entregados (Vercel Cron) ──────────────────────────────────

export class CompleteOrdersCommand {
  constructor(readonly limit = 500) {}
}

export interface CompleteOrdersResult {
  /** Pedidos entregados revisados. */
  readonly checked: number;
  readonly completed: number;
}

/**
 * Pasa a `completed` los pedidos entregados cuyo plazo de devolución venció (doc 05 §3.1): el
 * vigente **en la fecha de compra** (`return_window_days`), contado desde la última entrega en
 * fecha de Lima, igual que `returns`. Los que tienen una devolución en curso o un contracargo
 * abierto esperan. Un pedido que cambió entre tanto se salta y se revisa en la próxima corrida.
 */
@CommandHandler(CompleteOrdersCommand)
export class CompleteOrdersHandler implements ICommandHandler<CompleteOrdersCommand, CompleteOrdersResult> {
  private readonly logger = new Logger(CompleteOrdersHandler.name);

  constructor(
    @Inject(ORDER_COMPLETION_CANDIDATES) private readonly candidates: OrderCompletionCandidates,
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(STORE_POLICIES) private readonly policies: StorePolicies,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ limit }: CompleteOrdersCommand): Promise<CompleteOrdersResult> {
    const now = this.clock.now();
    const candidates = await this.candidates.delivered(limit);
    // El plazo depende solo del día de compra: una consulta por día, no por pedido.
    const windows = new Map<string, Promise<number>>();
    const windowFor = (placedAt: Date) => {
      const day = limaDate(placedAt);
      if (!windows.has(day)) windows.set(day, this.policies.returnWindowDays(placedAt));
      return windows.get(day)!;
    };
    let completed = 0;
    for (const candidate of candidates) {
      if (!returnWindowClosed(candidate.lastDeliveredAt, await windowFor(candidate.placedAt), now)) continue;
      const order = await this.orders.findById(candidate.id);
      if (order === null) continue;
      const version = order.version;
      if (!order.complete(now).ok) continue;
      try {
        await this.orders.save(order, version);
        completed += 1;
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError)) throw error;
        this.logger.warn(
          { orderId: candidate.id },
          'Pedido modificado mientras se cerraba: se reintenta mañana',
        );
      }
    }
    return { checked: candidates.length, completed };
  }
}

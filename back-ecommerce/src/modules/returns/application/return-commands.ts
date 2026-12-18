import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CommandHandler,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type IntegrationEvent } from '@commerce/contracts';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { loadOrderFor, type OrderRequester } from '../../orders/application/order-commands';
import { ORDER_SHIPMENT_STORE, type OrderShipmentStore } from '../../orders/application/order-shipments';
import {
  GUEST_ORDER_ACCESS,
  type GuestOrderAccess,
  ORDER_REPOSITORY,
  type OrderRepository,
} from '../../orders/application/ports';
import { type Order } from '../../orders/domain/order';
import { ReturnRefundSucceeded } from '../../payments/application/settlement';
import { STORE_POLICIES, type StorePolicies } from '../../../shared/application/store-policies';
import {
  type DeliveredShipment,
  type ReturnableLine,
  returnableLines,
  type ReturnableOrder,
  type ReturnReason,
  ReturnRequest,
  type ReturnRequestProps,
} from '../domain/return-request';
import {
  RETURN_QUERIES,
  RETURN_REASONS,
  RETURN_REFUNDS,
  RETURN_REPOSITORY,
  type ReturnListFilter,
  type ReturnQueries,
  type ReturnReasons,
  type ReturnRefunds,
  type ReturnRefundStatus,
  type ReturnRepository,
  type ReturnSummary,
} from './ports';
import { refundCompletedMessage, returnRequestedMessage } from './return-events';
import { ReturnNotifications } from './return-notifications';

const notFound = () => err(DomainError.notFound('returns.not_found', 'No encontramos esa devolución'));

const versionMismatch = (currentVersion: number) =>
  err(
    DomainError.conflict('returns.version_mismatch', 'La devolución cambió; recárgala', { currentVersion }),
  );

/** Lo que una devolución necesita del pedido (contrato congelado: precios, IGV, envío). */
export function returnableOrder(order: Order, windowDays: number): ReturnableOrder {
  const s = order.snapshot();
  const linesTax = s.lines.reduce((sum, line) => sum + line.taxCents, 0);
  return {
    id: s.id,
    number: s.number,
    customerId: s.customerId,
    customerName: s.customerName,
    email: s.email,
    paid:
      (s.status === 'confirmed' || s.status === 'completed') &&
      (s.paymentStatus === 'paid' || s.paymentStatus === 'partially_refunded'),
    lines: s.lines.map((line) => ({
      id: line.id,
      sku: line.sku,
      productTitle: line.productTitle,
      variantTitle: line.variantTitle,
      quantity: line.quantity,
      totalCents: line.totalCents,
      taxCents: line.taxCents,
      isGift: line.isGift,
    })),
    shippingNetCents: Math.max(s.shippingLine.priceCents - s.shippingLine.discountCents, 0),
    shippingTaxCents: Math.max(s.totals.taxCents - linesTax, 0),
    windowDays,
  };
}

async function deliveredShipments(store: OrderShipmentStore, orderId: string): Promise<DeliveredShipment[]> {
  return (await store.forOrder(orderId)).flatMap((shipment) =>
    shipment.status === 'delivered' && shipment.deliveredAt !== null
      ? [{ deliveredAt: shipment.deliveredAt, items: shipment.items }]
      : [],
  );
}

// ─── Tienda ─────────────────────────────────────────────────────────────────

export interface ReturnOptions {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly windowDays: number;
  readonly lines: readonly ReturnableLine[];
  readonly reasons: readonly ReturnReason[];
}

export class GetReturnOptionsQuery {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
  ) {}
}

/** Qué se puede devolver hoy del pedido y con qué motivos (pantalla «Devolver productos»). */
@QueryHandler(GetReturnOptionsQuery)
export class GetReturnOptionsHandler implements IQueryHandler<
  GetReturnOptionsQuery,
  Result<ReturnOptions, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(ORDER_SHIPMENT_STORE) private readonly shipments: OrderShipmentStore,
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    @Inject(RETURN_REASONS) private readonly reasons: ReturnReasons,
    @Inject(STORE_POLICIES) private readonly policies: StorePolicies,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ orderId, requester }: GetReturnOptionsQuery): Promise<Result<ReturnOptions, DomainError>> {
    const order = await loadOrderFor(this.orders, this.guests, orderId, requester);
    if (!order.ok) return order;
    const source = returnableOrder(order.value, await this.policies.returnWindowDays(order.value.placedAt));
    const lines = source.paid
      ? returnableLines(
          source,
          await deliveredShipments(this.shipments, orderId),
          await this.returns.forOrder(orderId),
          this.clock.now(),
        )
      : [];
    return ok({
      orderId,
      orderNumber: source.number,
      windowDays: source.windowDays,
      lines,
      reasons: await this.reasons.list(),
    });
  }
}

export interface RequestReturnInput {
  readonly reasonCode: string;
  readonly items: readonly { readonly orderLineId: string; readonly quantity: number }[];
  readonly comment: string | null;
}

export class RequestReturnCommand {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
    readonly input: RequestReturnInput,
  ) {}
}

/**
 * El cliente (o el invitado con el token de su carrito) pide la devolución. Se numera y se guarda
 * con el pedido bloqueado (dos solicitudes a la vez no devuelven más unidades de las entregadas);
 * si queda aprobada, `ReturnRequested` va al outbox en la misma transacción.
 */
@CommandHandler(RequestReturnCommand)
export class RequestReturnHandler implements ICommandHandler<
  RequestReturnCommand,
  Result<ReturnRequestProps, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(ORDER_SHIPMENT_STORE) private readonly shipments: OrderShipmentStore,
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    @Inject(RETURN_REASONS) private readonly reasons: ReturnReasons,
    private readonly notifications: ReturnNotifications,
    @Inject(STORE_POLICIES) private readonly policies: StorePolicies,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: RequestReturnCommand): Promise<Result<ReturnRequestProps, DomainError>> {
    const order = await loadOrderFor(this.orders, this.guests, cmd.orderId, cmd.requester);
    if (!order.ok) return order;
    const reason = await this.reasons.find(cmd.input.reasonCode);
    if (reason === null) {
      return err(DomainError.validation('returns.reason_not_found', 'Elige un motivo de la lista'));
    }
    const shipments = await deliveredShipments(this.shipments, cmd.orderId);
    const source = returnableOrder(order.value, await this.policies.returnWindowDays(order.value.placedAt));
    const now = this.clock.now();
    const created = await this.returns.create(
      cmd.orderId,
      (number, previous) =>
        ReturnRequest.request({
          id: this.ids.next(),
          number,
          order: source,
          shipments,
          previous,
          reason,
          items: cmd.input.items,
          comment: cmd.input.comment,
          itemIds: cmd.input.items.map(() => this.ids.next()),
          now,
        }),
      (request) => [returnRequestedMessage(request, this.ids.next())].filter((m) => m !== null),
    );
    if (!created.ok) return created;
    await this.notifications.requested(created.value);
    return ok(created.value.snapshot());
  }
}

export class ListOrderReturnsQuery {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
  ) {}
}

/** Devoluciones del pedido (mismo acceso que el pedido). */
@QueryHandler(ListOrderReturnsQuery)
export class ListOrderReturnsHandler implements IQueryHandler<
  ListOrderReturnsQuery,
  Result<ReturnRequestProps[], DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
  ) {}

  async execute({
    orderId,
    requester,
  }: ListOrderReturnsQuery): Promise<Result<ReturnRequestProps[], DomainError>> {
    const order = await loadOrderFor(this.orders, this.guests, orderId, requester);
    if (!order.ok) return order;
    return ok((await this.returns.forOrder(orderId)).map((request) => request.snapshot()));
  }
}

export class CancelReturnCommand {
  constructor(
    readonly orderId: string,
    readonly returnId: string,
    readonly requester: OrderRequester,
  ) {}
}

/** El cliente desiste de una devolución que aún espera revisión. */
@CommandHandler(CancelReturnCommand)
export class CancelReturnHandler implements ICommandHandler<
  CancelReturnCommand,
  Result<ReturnRequestProps, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: CancelReturnCommand): Promise<Result<ReturnRequestProps, DomainError>> {
    const order = await loadOrderFor(this.orders, this.guests, cmd.orderId, cmd.requester);
    if (!order.ok) return order;
    const request = await this.returns.findById(cmd.returnId);
    if (request === null || request.orderId !== cmd.orderId) return notFound();
    const version = request.version;
    const cancelled = request.cancel(this.clock.now());
    if (!cancelled.ok) return cancelled;
    try {
      await this.returns.save(request, version, []);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return versionMismatch(version);
      throw error;
    }
    return ok(request.snapshot());
  }
}

// ─── Backoffice ─────────────────────────────────────────────────────────────

export class ListReturnsQuery {
  constructor(readonly filter: ReturnListFilter) {}
}

@QueryHandler(ListReturnsQuery)
export class ListReturnsHandler implements IQueryHandler<
  ListReturnsQuery,
  { items: ReturnSummary[]; total: number }
> {
  constructor(@Inject(RETURN_QUERIES) private readonly queries: ReturnQueries) {}

  execute({ filter }: ListReturnsQuery): Promise<{ items: ReturnSummary[]; total: number }> {
    return this.queries.list(filter);
  }
}

export interface ReturnDetail {
  readonly request: ReturnRequestProps;
  readonly refund: { readonly id: string; readonly status: ReturnRefundStatus } | null;
}

export class GetReturnQuery {
  constructor(readonly returnId: string) {}
}

@QueryHandler(GetReturnQuery)
export class GetReturnHandler implements IQueryHandler<GetReturnQuery, Result<ReturnDetail, DomainError>> {
  constructor(
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    @Inject(RETURN_REFUNDS) private readonly refunds: ReturnRefunds,
  ) {}

  async execute({ returnId }: GetReturnQuery): Promise<Result<ReturnDetail, DomainError>> {
    const request = await this.returns.findById(returnId);
    if (request === null) return notFound();
    return ok({
      request: request.snapshot(),
      refund: await this.refunds.latest(request.orderId, request.id),
    });
  }
}

export class DecideReturnCommand {
  constructor(
    readonly returnId: string,
    readonly staffId: string,
    readonly expectedVersion: number,
    readonly decision: { readonly approve: true } | { readonly approve: false; readonly reason: string },
  ) {}
}

/**
 * El personal aprueba (sale `ReturnRequested` al ERP) o rechaza una devolución que no se aprobó
 * sola (defecto o daño), y se le avisa al cliente.
 */
@CommandHandler(DecideReturnCommand)
export class DecideReturnHandler implements ICommandHandler<
  DecideReturnCommand,
  Result<ReturnRequestProps, DomainError>
> {
  constructor(
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    private readonly notifications: ReturnNotifications,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: DecideReturnCommand): Promise<Result<ReturnRequestProps, DomainError>> {
    const request = await this.returns.findById(cmd.returnId);
    if (request === null) return notFound();
    if (request.version !== cmd.expectedVersion) return versionMismatch(request.version);
    const now = this.clock.now();
    const decided = cmd.decision.approve
      ? request.approve(cmd.staffId, now)
      : request.reject(cmd.staffId, cmd.decision.reason, now);
    if (!decided.ok) return decided;
    const message = returnRequestedMessage(request, this.ids.next());
    try {
      await this.returns.save(request, cmd.expectedVersion, message === null ? [] : [message]);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return versionMismatch(cmd.expectedVersion);
      throw error;
    }
    await (cmd.decision.approve
      ? this.notifications.approved(request)
      : this.notifications.rejected(request));
    return ok(request.snapshot());
  }
}

/**
 * Resuelve una devolución reembolsada: la marca `resolved` y escribe `RefundCompleted` (el ERP
 * emite la nota de crédito). Idempotente: si ya estaba resuelta no hace nada.
 */
@Injectable()
export class ReturnResolution {
  constructor(
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async resolve(returnId: string, refundId: string, refundedAt: Date): Promise<ReturnRequest | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const request = await this.returns.findById(returnId);
      if (request === null) return null;
      const version = request.version;
      const resolved = request.resolve(refundedAt);
      if (!resolved.ok || !resolved.value) return request;
      const message = refundCompletedMessage(request, refundId, this.ids.next());
      try {
        await this.returns.save(request, version, message === null ? [] : [message]);
        return request;
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError)) throw error;
      }
    }
    throw new ConcurrencyConflictError('ReturnRequest', returnId);
  }
}

export class RefundReturnCommand {
  constructor(
    readonly returnId: string,
    readonly staffId: string,
    readonly expectedVersion: number,
  ) {}
}

/**
 * El personal reembolsa lo aprobado en la inspección (`ecommerce:payments.refund`) por Culqi.
 * Si ya hay un reembolso confirmado para esta devolución, solo la resuelve (reintento seguro).
 */
@CommandHandler(RefundReturnCommand)
export class RefundReturnHandler implements ICommandHandler<
  RefundReturnCommand,
  Result<ReturnRequestProps, DomainError>
> {
  constructor(
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    @Inject(RETURN_REFUNDS) private readonly refunds: ReturnRefunds,
    private readonly resolution: ReturnResolution,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: RefundReturnCommand): Promise<Result<ReturnRequestProps, DomainError>> {
    const request = await this.returns.findById(cmd.returnId);
    if (request === null) return notFound();
    if (request.version !== cmd.expectedVersion) return versionMismatch(request.version);
    if (request.status === 'resolved') return ok(request.snapshot());
    const s = request.snapshot();
    if (s.status !== 'inspected' || s.approvedRefundCents === null) {
      return err(
        DomainError.conflict('returns.not_inspected', 'La devolución aún no fue recibida e inspeccionada', {
          status: s.status,
        }),
      );
    }
    let latest = await this.refunds.latest(s.orderId, s.id);
    if (latest?.status === 'pending') {
      return err(
        DomainError.conflict(
          'payments.refund_pending',
          'Hay un reembolso de esta devolución sin confirmar: concilia el pago antes de reintentar',
        ),
      );
    }
    if (latest?.status !== 'succeeded') {
      const refunded = await this.refunds.refund({
        orderId: s.orderId,
        returnId: s.id,
        amountCents: s.approvedRefundCents,
        reason: `Devolución #${s.number}`,
        staffId: cmd.staffId,
      });
      if (!refunded.ok) return refunded;
      latest = await this.refunds.latest(s.orderId, s.id);
      if (latest?.status !== 'succeeded') throw new Error(`Reembolso de la devolución ${s.id} sin confirmar`);
    }
    const resolved = await this.resolution.resolve(s.id, latest.id, this.clock.now());
    return ok((resolved ?? request).snapshot());
  }
}

/** Un reembolso de devolución confirmado al conciliar (o al pedirlo) resuelve la devolución. */
@EventsHandler(ReturnRefundSucceeded)
export class ReturnRefundSucceededHandler implements IEventHandler<ReturnRefundSucceeded> {
  private readonly logger = new Logger(ReturnRefundSucceededHandler.name);

  constructor(private readonly resolution: ReturnResolution) {}

  async handle(event: ReturnRefundSucceeded): Promise<void> {
    try {
      await this.resolution.resolve(event.returnRequestId, event.refundId, event.refundedAt);
    } catch (error) {
      // El botón «Reembolsar» del backoffice la resuelve igual (ve el reembolso confirmado).
      this.logger.error(`No se pudo resolver la devolución ${event.returnRequestId}: ${String(error)}`);
    }
  }
}

// ─── ERP ────────────────────────────────────────────────────────────────────

/**
 * `ReturnInspected` del ERP: registra la recepción y qué se aceptó, calcula el reembolso y le
 * avisa al cliente el resultado (el monto a reembolsar o, si no se aceptó nada, el rechazo). Repetido = `duplicate`; devolución desconocida = `stale`.
 */
@Injectable()
export class ReturnInspectedEvents implements ErpEventHandler {
  readonly eventTypes = ['ReturnInspected'] as const;

  constructor(
    @Inject(RETURN_REPOSITORY) private readonly returns: ReturnRepository,
    private readonly notifications: ReturnNotifications,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>> {
    if (event.eventType !== 'ReturnInspected') {
      return err(
        DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`),
      );
    }
    const p = event.payload;
    const request = await this.returns.findById(p.returnId);
    if (request === null || request.orderId !== p.orderId) return ok('stale');
    const version = request.version;
    const inspected = request.inspect({
      receiptNumber: p.receiptNumber,
      receivedAt: new Date(p.receivedAt),
      inspectedAt: new Date(p.inspectedAt),
      items: p.items,
    });
    if (!inspected.ok) return inspected;
    if (!inspected.value) return ok('duplicate');
    try {
      await this.returns.save(request, version, []);
    } catch (error) {
      if (!(error instanceof ConcurrencyConflictError)) throw error;
      return err(DomainError.conflict('returns.concurrent_update', 'La devolución cambió: reintenta'));
    }
    if (request.status === 'rejected_after_inspection') await this.notifications.rejected(request);
    if (request.status === 'inspected') await this.notifications.inspected(request);
    return ok('applied');
  }
}

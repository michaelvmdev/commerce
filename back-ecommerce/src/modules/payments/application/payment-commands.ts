import { Inject, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { loadOrderFor, type OrderRequester } from '../../orders/application/order-commands';
import {
  GUEST_ORDER_ACCESS,
  type GuestOrderAccess,
  ORDER_REPOSITORY,
  type OrderRepository,
} from '../../orders/application/ports';
import { type ClientContext, type Order, type OrderProps } from '../../orders/domain/order';
import { methodOfSource, Payment, type PaymentProps } from '../domain/payment';
import {
  type ChargeRequest,
  PAYMENT_GATEWAY,
  PAYMENT_REPOSITORY,
  type PaymentGateway,
  type PaymentRepository,
  STOCK_RESERVATIONS,
  type StockReservations,
  type ThreeDsParameters,
  WEBHOOK_INBOX,
  type WebhookInbox,
} from './ports';
import { PaymentSettlement } from './settlement';

/** Culqi cobra desde S/ 1.00. */
export const MIN_CHARGE_CENTS = 100;

const notFound = () => err(DomainError.notFound('orders.not_found', 'No encontramos ese pedido'));

/** El pago vigente del pedido (los cargos sueltos devueltos no cuentan). */
export async function mainPayment(payments: PaymentRepository, orderId: string): Promise<Payment | null> {
  return (await payments.findByOrder(orderId)).find((payment) => !payment.isStray) ?? null;
}

// ─── Configuración para el navegador ──────────────────────────────────────────

export interface PaymentSettings {
  readonly provider: 'culqi';
  readonly enabled: boolean;
  readonly publicKey: string | null;
  readonly currency: 'PEN';
}

export class GetPaymentSettingsQuery {}

@QueryHandler(GetPaymentSettingsQuery)
export class GetPaymentSettingsHandler implements IQueryHandler<GetPaymentSettingsQuery, PaymentSettings> {
  constructor(@Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway) {}

  execute(): Promise<PaymentSettings> {
    return Promise.resolve({
      provider: 'culqi',
      enabled: this.gateway.enabled,
      publicKey: this.gateway.publicKey,
      currency: 'PEN',
    });
  }
}

// ─── Pagar un pedido ──────────────────────────────────────────────────────────

export interface PayOrderInput {
  /** Token de Culqi creado en el navegador (`tkn_…` tarjeta, `ype_…` Yape). */
  readonly sourceId: string;
  readonly installments: number | null;
  readonly deviceFingerprintId: string | null;
  /** Solo en el segundo intento, tras completar la autenticación 3DS. */
  readonly authentication3DS: ThreeDsParameters | null;
}

export type PayStatus = 'paid' | 'requires_authentication' | 'processing';

export interface PayOutcome {
  readonly status: PayStatus;
  readonly userMessage: string | null;
  readonly payment: PaymentProps;
  readonly order: OrderProps;
}

export class PayOrderCommand {
  constructor(
    readonly orderId: string,
    readonly requester: OrderRequester,
    readonly input: PayOrderInput,
    readonly idempotencyKey: string,
    readonly client: ClientContext,
  ) {}
}

/** «Pedro Pablo Quispe Mamani» → nombres y apellidos aproximados para el antifraude. */
function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0]!, lastName: parts[0]! };
  const cut = parts.length >= 4 ? parts.length - 2 : parts.length - 1;
  return { firstName: parts.slice(0, cut).join(' '), lastName: parts.slice(cut).join(' ') };
}

function chargeRequestFor(
  order: OrderProps,
  payment: Payment,
  attemptId: string,
  input: PayOrderInput,
): ChargeRequest {
  const address = order.shippingAddress;
  return {
    amountCents: payment.amountCents,
    currency: 'PEN',
    email: order.email,
    sourceId: input.sourceId,
    installments: input.installments,
    description: `Pedido #${order.number}`,
    metadata: {
      order_id: order.id,
      order_number: String(order.number),
      payment_id: payment.id,
      attempt_id: attemptId,
    },
    antifraud: {
      ...splitName(order.customerName),
      address: address.addressLine1.slice(0, 100),
      addressCity: address.district,
      countryCode: 'PE',
      phoneNumber: order.phone.replace(/^\+51/, ''),
      deviceFingerprintId: input.deviceFingerprintId,
    },
    authentication3DS: input.authentication3DS,
  };
}

/**
 * Cobra el pedido con el token de Culqi (doc 04 §3). Primero reserva el stock en el ERP (doc 17
 * §3.4): sin stock → 422 `payments.insufficient_stock` con las líneas; ERP sin respuesta → 409
 * `payments.stock_unavailable` (no se cobra). Antes de llamar a la pasarela guarda el
 * intento (con bloqueo: dos pestañas no cobran dos veces); después aplica el resultado:
 * aprobado → pedido confirmado; 3DS → el front autentica y reintenta con otra clave; rechazado →
 * 422 `payments.declined` (se puede reintentar con otra tarjeta); sin respuesta → `processing`
 * (lo resuelve el webhook).
 */
@CommandHandler(PayOrderCommand)
export class PayOrderHandler implements ICommandHandler<PayOrderCommand, Result<PayOutcome, DomainError>> {
  private readonly logger = new Logger(PayOrderHandler.name);

  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(GUEST_ORDER_ACCESS) private readonly guests: GuestOrderAccess,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly settlement: PaymentSettlement,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(STOCK_RESERVATIONS) private readonly stock: StockReservations,
  ) {}

  async execute(cmd: PayOrderCommand): Promise<Result<PayOutcome, DomainError>> {
    const loaded = await loadOrderFor(this.orders, this.guests, cmd.orderId, cmd.requester);
    if (!loaded.ok) return loaded;
    const order = loaded.value;
    const now = this.clock.now();
    if (order.status !== 'pending_payment') {
      return err(
        DomainError.businessRule('payments.order_not_payable', 'Este pedido ya no está pendiente de pago', {
          status: order.status,
          paymentStatus: order.paymentStatus,
        }),
      );
    }
    if (order.expiresAt !== null && order.expiresAt <= now) {
      return err(
        DomainError.businessRule(
          'payments.order_expired',
          'Venció el plazo para pagar este pedido; vuelve a armar tu carrito',
        ),
      );
    }
    if (order.totals.totalCents < MIN_CHARGE_CENTS) {
      return err(
        DomainError.businessRule(
          'payments.amount_below_minimum',
          'El monto mínimo para pagar con tarjeta o Yape es S/ 1.00',
        ),
      );
    }
    const method = methodOfSource(cmd.input.sourceId);
    if (method === null) {
      return err(DomainError.validation('payments.invalid_source', 'El token de pago no es válido'));
    }

    const reserved = await this.reserveStock(order);
    if (!reserved.ok) return reserved;

    const existing = await mainPayment(this.payments, order.id);
    const payment =
      existing ??
      Payment.open({
        id: this.ids.next(),
        orderId: order.id,
        amountCents: order.totals.totalCents,
        method,
        now,
      });
    const expectedVersion = existing === null ? null : existing.version;
    const attemptId = this.ids.next();
    const started = payment.startAttempt({
      attemptId,
      idempotencyKey: cmd.idempotencyKey,
      method,
      ip: cmd.client.ip,
      userAgent: cmd.client.userAgent,
      now,
    });
    if (!started.ok) return started;
    try {
      await this.payments.save(payment, expectedVersion);
    } catch (error) {
      if (!(error instanceof ConcurrencyConflictError)) throw error;
      return err(
        DomainError.conflict(
          'payments.attempt_in_progress',
          'Estamos procesando otro intento de pago de este pedido; espera un momento',
        ),
      );
    }

    const result = await this.gateway.charge(
      chargeRequestFor(order.snapshot(), payment, attemptId, cmd.input),
    );
    switch (result.kind) {
      case 'succeeded': {
        const settled = await this.settlement.applyCharge(payment.id, attemptId, result.charge);
        if (settled.outcome === 'refunded') {
          return err(
            DomainError.businessRule(
              'payments.order_not_payable',
              'El pedido se canceló mientras se procesaba el pago: devolvimos el cobro',
            ),
          );
        }
        return ok(this.outcome('paid', null, settled.payment, settled.order));
      }
      case 'requires_authentication':
        payment.requireAuthentication(attemptId, result.userMessage);
        await this.payments.save(payment, payment.version);
        return ok(this.outcome('requires_authentication', result.userMessage, payment, order));
      case 'declined':
        payment.decline(
          attemptId,
          { chargeId: result.chargeId, code: result.code, message: result.merchantMessage },
          now,
        );
        await this.payments.save(payment, payment.version);
        return err(
          DomainError.businessRule(
            'payments.declined',
            result.userMessage ?? 'Tu pago fue rechazado. Intenta con otra tarjeta o medio de pago.',
            { declineCode: result.code },
          ),
        );
      case 'unavailable':
        this.logger.warn(`Cobro del pedido ${order.id} sin respuesta de la pasarela: ${result.message}`);
        payment.markOutcomeUnknown(attemptId, result.message);
        await this.payments.save(payment, payment.version);
        return ok(
          this.outcome(
            'processing',
            'Estamos confirmando tu pago con el banco. Revisa el estado de tu pedido en unos minutos.',
            payment,
            order,
          ),
        );
    }
  }

  /** Reserva idempotente por pedido: cada reintento (otra tarjeta, 3DS) renueva la misma reserva. */
  private async reserveStock(order: Order): Promise<Result<void, DomainError>> {
    const lines = order.snapshot().lines.filter((line) => line.variantId !== null);
    if (lines.length === 0) return ok(undefined);
    const result = await this.stock.reserve({
      orderId: order.id,
      lines: lines.map((line) => ({
        orderLineId: line.id,
        variantId: line.variantId!,
        quantity: line.quantity,
      })),
    });
    switch (result.kind) {
      case 'reserved':
        return ok(undefined);
      case 'insufficient_stock': {
        const skus = new Map(lines.map((line) => [line.variantId, line.sku]));
        return err(
          DomainError.businessRule(
            'payments.insufficient_stock',
            'Algunos productos ya no tienen stock suficiente. Ajusta tu pedido para continuar.',
            {
              lines: result.lines.map((line) => ({ ...line, sku: skus.get(line.variantId) ?? null })),
            },
          ),
        );
      }
      case 'unavailable':
        this.logger.warn(`Reserva de stock del pedido ${order.id} sin respuesta del ERP: ${result.message}`);
        return err(
          DomainError.conflict(
            'payments.stock_unavailable',
            'No pudimos confirmar el stock de tu pedido. Intenta nuevamente en un momento; no se hizo ningún cobro.',
          ),
        );
    }
  }

  private outcome(status: PayStatus, userMessage: string | null, payment: Payment, order: Order): PayOutcome {
    return { status, userMessage, payment: payment.snapshot(), order: order.snapshot() };
  }
}

// ─── Webhook de la pasarela ───────────────────────────────────────────────────

export class HandlePaymentWebhookCommand {
  constructor(
    /** Id del evento del proveedor (o una huella del cuerpo si no trae). */
    readonly eventId: string,
    readonly eventType: string,
    /** El objeto del evento (`data`), ya decodificado si llegó como texto JSON. */
    readonly data: unknown,
    readonly payload: unknown,
    readonly authenticated: boolean,
  ) {}
}

export type WebhookOutcome = 'processed' | 'duplicate' | 'ignored';

const CHARGE_ID = /^chr_(test|live)_[A-Za-z0-9]+$/;

/**
 * Webhook de Culqi (doc 04 §4): se deduplica por id de evento y **no se confía en su contenido**:
 * del evento solo se toma el id del cargo y se consulta a Culqi con la llave secreta. Resuelve los
 * cobros cuya respuesta se perdió (tiempo agotado, pestaña cerrada) y los rechazos asíncronos.
 */
@CommandHandler(HandlePaymentWebhookCommand)
export class HandlePaymentWebhookHandler implements ICommandHandler<
  HandlePaymentWebhookCommand,
  WebhookOutcome
> {
  constructor(
    @Inject(WEBHOOK_INBOX) private readonly inbox: WebhookInbox,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly settlement: PaymentSettlement,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: HandlePaymentWebhookCommand): Promise<WebhookOutcome> {
    const record = await this.inbox.receive({
      externalEventId: cmd.eventId,
      eventType: cmd.eventType,
      payload: cmd.payload,
      authenticated: cmd.authenticated,
      now: this.clock.now(),
    });
    if (record.kind === 'duplicate') return 'duplicate';
    try {
      const note = await this.process(cmd.data);
      await this.inbox.markProcessed(record.id, this.clock.now(), note);
      return note === null ? 'processed' : 'ignored';
    } catch (error) {
      await this.inbox.markFailed(record.id, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  /** null = procesado; texto = ignorado (y por qué). */
  private async process(data: unknown): Promise<string | null> {
    const object = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    const chargeId = typeof object.id === 'string' ? object.id : null;
    if (object.object !== 'charge' || chargeId === null || !CHARGE_ID.test(chargeId)) return 'not_a_charge';

    const known = await this.payments.findByChargeId(chargeId);
    if (known !== null && known.isPaid) return 'already_applied';

    const lookup = await this.gateway.getCharge(chargeId);
    if (lookup.kind === 'not_found') return 'charge_not_found';
    const payment = await this.paymentOf(lookup.metadata);
    if (payment === null) return 'unknown_payment';
    const attemptId = lookup.metadata.attempt_id ?? null;

    if (lookup.kind === 'succeeded') {
      await this.settlement.applyCharge(payment.id, attemptId, lookup.charge);
      return null;
    }
    if (payment.isPaid) return 'already_paid';
    const version = payment.version;
    payment.decline(attemptId, { chargeId, code: lookup.code, message: lookup.message }, this.clock.now());
    await this.payments.save(payment, version);
    return null;
  }

  private async paymentOf(metadata: Readonly<Record<string, string>>): Promise<Payment | null> {
    const paymentId = metadata.payment_id;
    if (paymentId === undefined) return null;
    const payment = await this.payments.findById(paymentId);
    return payment !== null && payment.orderId === metadata.order_id ? payment : null;
  }
}

// ─── Backoffice: devoluciones, conciliación y consulta ────────────────────────

export interface OrderPayments {
  readonly order: OrderProps;
  readonly payments: readonly PaymentProps[];
}

export class ListOrderPaymentsQuery {
  constructor(readonly orderId: string) {}
}

@QueryHandler(ListOrderPaymentsQuery)
export class ListOrderPaymentsHandler implements IQueryHandler<
  ListOrderPaymentsQuery,
  Result<OrderPayments, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
  ) {}

  async execute({ orderId }: ListOrderPaymentsQuery): Promise<Result<OrderPayments, DomainError>> {
    const order = await this.orders.findById(orderId);
    if (order === null) return notFound();
    const payments = await this.payments.findByOrder(orderId);
    return ok({ order: order.snapshot(), payments: payments.map((payment) => payment.snapshot()) });
  }
}

export class RefundOrderCommand {
  constructor(
    readonly orderId: string,
    readonly staffId: string,
    readonly amountCents: number,
    readonly reason: string,
    /** Cancelar el pedido además de devolver (solo devolución total y sin preparar). */
    readonly cancelOrder: boolean,
    readonly expectedOrderVersion: number,
    /** Reembolso de una devolución de productos (la resuelve al confirmarse). */
    readonly returnRequestId: string | null = null,
  ) {}
}

/**
 * Devolución total o parcial de un pedido pagado (atención al cliente). Se registra pendiente
 * **antes** de llamar a Culqi (no se pide dos veces) y, confirmada, cambia el estado de pago del
 * pedido; con `cancelOrder`, además lo cancela (devolución total de un pedido sin preparar).
 */
@CommandHandler(RefundOrderCommand)
export class RefundOrderHandler implements ICommandHandler<
  RefundOrderCommand,
  Result<OrderPayments, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    private readonly settlement: PaymentSettlement,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: RefundOrderCommand): Promise<Result<OrderPayments, DomainError>> {
    const order = await this.orders.findById(cmd.orderId);
    if (order === null) return notFound();
    if (order.version !== cmd.expectedOrderVersion) {
      return err(
        DomainError.conflict('orders.version_mismatch', 'El pedido cambió; recárgalo', {
          currentVersion: order.version,
        }),
      );
    }
    const payment = await mainPayment(this.payments, order.id);
    if (payment === null || !payment.isPaid) {
      return err(DomainError.businessRule('payments.not_refundable', 'El pedido no tiene un pago cobrado'));
    }
    if (cmd.cancelOrder) {
      if (cmd.amountCents !== payment.refundableCents()) {
        return err(
          DomainError.validation(
            'payments.cancel_requires_full_refund',
            'Para cancelar el pedido hay que devolver todo lo cobrado',
            { refundableCents: payment.refundableCents() },
          ),
        );
      }
      if (order.status !== 'confirmed' || order.fulfillmentStatus !== 'unfulfilled') {
        return err(
          DomainError.businessRule(
            'orders.cannot_cancel',
            'El pedido ya está en preparación o despachado: corresponde una devolución de productos',
            { status: order.status, fulfillmentStatus: order.fulfillmentStatus },
          ),
        );
      }
    }
    const now = this.clock.now();
    const refundId = this.ids.next();
    const actor = { type: 'staff' as const, id: cmd.staffId };
    const requested = payment.requestRefund({
      refundId,
      amountCents: cmd.amountCents,
      reason: cmd.reason,
      actor,
      now,
      returnRequestId: cmd.returnRequestId,
    });
    if (!requested.ok) return requested;
    try {
      await this.payments.save(payment, payment.version);
    } catch (error) {
      if (!(error instanceof ConcurrencyConflictError)) throw error;
      return err(
        DomainError.conflict('payments.refund_in_progress', 'Otra devolución de este pago está en curso'),
      );
    }
    const execution = await this.settlement.executeRefund(payment, refundId, 'solicitud_comprador', {
      order,
      actor,
      reason: payment.snapshot().refunds.find((r) => r.id === refundId)!.reason,
      cancel: cmd.cancelOrder,
    });
    if (execution === 'failed') {
      const failure = payment.snapshot().refunds.find((r) => r.id === refundId)?.failureMessage;
      return err(
        DomainError.businessRule(
          'payments.refund_failed',
          `Culqi rechazó la devolución: ${failure ?? 'sin detalle'}`,
        ),
      );
    }
    if (execution === 'pending') {
      return err(
        DomainError.conflict(
          'payments.refund_pending',
          'Culqi no respondió: la devolución quedó pendiente. Concilia el pago antes de reintentar.',
        ),
      );
    }
    const fresh = await this.orders.findById(order.id);
    return ok({
      order: (fresh ?? order).snapshot(),
      payments: (await this.payments.findByOrder(order.id)).map((p) => p.snapshot()),
    });
  }
}

export class SyncPaymentCommand {
  constructor(
    readonly paymentId: string,
    readonly staffId: string,
  ) {}
}

/**
 * Concilia un pago con Culqi (botón del backoffice y base del barrido diario, doc 04 §6): aplica
 * un cargo aprobado que no teníamos y resuelve la devolución pendiente según lo que Culqi devolvió.
 */
@CommandHandler(SyncPaymentCommand)
export class SyncPaymentHandler implements ICommandHandler<
  SyncPaymentCommand,
  Result<OrderPayments, DomainError>
> {
  constructor(
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly settlement: PaymentSettlement,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: SyncPaymentCommand): Promise<Result<OrderPayments, DomainError>> {
    const payment = await this.payments.findById(cmd.paymentId);
    if (payment === null) {
      return err(DomainError.notFound('payments.not_found', 'No encontramos ese pago'));
    }
    const chargeId =
      payment.providerChargeId ??
      payment
        .snapshot()
        .attempts.map((attempt) => attempt.chargeId)
        .findLast((id): id is string => id !== null) ??
      null;
    if (chargeId !== null) {
      const lookup = await this.gateway.getCharge(chargeId);
      if (lookup.kind === 'succeeded') {
        if (!payment.isPaid) {
          await this.settlement.applyCharge(payment.id, null, lookup.charge);
        } else {
          await this.reconcileRefund(payment, lookup.charge, cmd.staffId);
        }
      }
    }
    const order = await this.orders.findById(payment.orderId);
    if (order === null) return notFound();
    return ok({
      order: order.snapshot(),
      payments: (await this.payments.findByOrder(order.id)).map((p) => p.snapshot()),
    });
  }

  private async reconcileRefund(
    payment: Payment,
    charge: Parameters<Payment['reconcileRefunds']>[0],
    staffId: string,
  ): Promise<void> {
    const refundId = payment.pendingRefundId();
    if (refundId === null) return;
    const refund = payment.snapshot().refunds.find((r) => r.id === refundId)!;
    const version = payment.version;
    const now = this.clock.now();
    payment.reconcileRefunds(charge, now);
    const succeeded = payment.snapshot().refunds.find((r) => r.id === refundId)!.status === 'succeeded';
    if (!succeeded || payment.isStray) {
      await this.payments.save(payment, version);
      return;
    }
    const order = await this.orders.findById(payment.orderId);
    if (order === null) {
      await this.payments.save(payment, version);
      return;
    }
    await this.settlement.saveRefunded(
      payment,
      version,
      { order, actor: { type: 'staff', id: staffId }, reason: refund.reason, cancel: false },
      now,
      refundId,
    );
  }
}

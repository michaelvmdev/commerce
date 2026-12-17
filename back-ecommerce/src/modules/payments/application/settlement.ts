import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  type DomainError,
  type IdGenerator,
  type Result,
} from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { OrderNotifications } from '../../orders/application/order-notifications';
import { ORDER_REPOSITORY, type OrderRepository } from '../../orders/application/ports';
import { type Actor, type Order } from '../../orders/domain/order';
import {
  type ChargeDetails,
  type Payment,
  Payment as PaymentAggregate,
  type PaymentMethod,
} from '../domain/payment';
import {
  PAYMENT_GATEWAY,
  PAYMENT_REPOSITORY,
  type PaymentGateway,
  type PaymentRepository,
  type RefundReasonCode,
} from './ports';

export type SettlementOutcome =
  /** El pedido quedó pagado. */
  | 'paid'
  /** El cargo ya estaba aplicado (respuesta y webhook del mismo cargo). */
  | 'already_paid'
  /** El cargo no correspondía (duplicado o pedido ya cancelado) y se devolvió (o se intentó). */
  | 'refunded';

export interface Settlement {
  readonly outcome: SettlementOutcome;
  readonly payment: Payment;
  readonly order: Order;
}

/** Qué hacer en el pedido cuando la devolución se confirma. */
export interface RefundEffect {
  readonly order: Order;
  readonly actor: Actor;
  readonly reason: string;
  /** Además de registrar la devolución, cancelar el pedido (devolución total sin preparar). */
  readonly cancel: boolean;
}

export type RefundExecution = 'succeeded' | 'failed' | 'pending';

/**
 * Evento interno (EventBus): la pasarela confirmó el reembolso de una devolución de productos, ya
 * sea al pedirlo o más tarde al conciliar. `returns` lo escucha para resolver la devolución.
 */
export class ReturnRefundSucceeded {
  constructor(
    readonly refundId: string,
    readonly orderId: string,
    readonly returnRequestId: string,
    readonly refundedAt: Date,
  ) {}
}

/** Una regla del dominio que aquí no debería fallar (ya se validó antes): si falla, es un error. */
function must(result: Result<unknown, DomainError>): void {
  if (!result.ok) throw new Error(result.error.message);
}

const SYSTEM: Actor = { type: 'system', id: null };
const MAX_RETRIES = 3;

/**
 * Liquida cargos aprobados (respuesta de la pasarela, webhook o conciliación) y ejecuta
 * devoluciones. Es el único lugar donde un pago y su pedido cambian juntos, en una transacción.
 * Garantías: aplicar el mismo cargo dos veces no hace nada; un cargo que no corresponde
 * (duplicado, por otro monto o con el pedido ya cancelado) **se devuelve** automáticamente.
 */
@Injectable()
export class PaymentSettlement {
  private readonly logger = new Logger(PaymentSettlement.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: OrderNotifications,
    @Optional() private readonly events?: EventBus,
  ) {}

  async applyCharge(paymentId: string, attemptId: string | null, charge: ChargeDetails): Promise<Settlement> {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      const payment = await this.payments.findById(paymentId);
      if (payment === null) throw new Error(`Pago ${paymentId} inexistente`);
      const order = await this.mustFindOrder(payment.orderId);
      const now = this.clock.now();
      const paymentVersion = payment.version;
      const orderVersion = order.version;

      const application = payment.applyCharge(charge, attemptId, now);
      if (application === 'already_applied') return { outcome: 'already_paid', payment, order };
      if (application === 'stray') return this.refundStray(payment, order, charge);

      try {
        if (order.status === 'pending_payment') {
          must(order.markPaid(now));
          await this.payments.save(payment, paymentVersion, { order, expectedVersion: orderVersion });
          // Respuesta y webhook del mismo cargo: solo uno llega aquí (el otro ve `already_applied`).
          await this.notifications.paid(order);
          return { outcome: 'paid', payment, order };
        }
        // El pedido se canceló (venció o lo canceló alguien) mientras se cobraba: se devuelve.
        await this.payments.save(payment, paymentVersion);
      } catch (error) {
        if (error instanceof ConcurrencyConflictError) continue;
        throw error;
      }
      this.logger.warn(
        `Cargo ${charge.chargeId} aprobado con el pedido ${order.id} ya ${order.status}: se devuelve`,
      );
      const refundId = this.ids.next();
      must(
        payment.requestRefund({
          refundId,
          amountCents: payment.refundableCents(),
          reason: 'Pago recibido con el pedido ya cancelado',
          actor: SYSTEM,
          now,
        }),
      );
      await this.payments.save(payment, payment.version);
      await this.executeRefund(payment, refundId, 'solicitud_comprador', {
        order,
        actor: SYSTEM,
        reason: 'Pago recibido con el pedido ya cancelado',
        cancel: false,
      });
      return { outcome: 'refunded', payment, order: await this.mustFindOrder(order.id) };
    }
    throw new ConcurrencyConflictError('Payment', paymentId);
  }

  /**
   * Llama a la pasarela por una devolución ya registrada como pendiente (guardada antes de llamar
   * para que no se pida dos veces) y guarda el resultado junto con el efecto en el pedido.
   * Si la pasarela no responde queda **pendiente**: la resuelve la conciliación.
   */
  async executeRefund(
    payment: Payment,
    refundId: string,
    reason: RefundReasonCode,
    effect: RefundEffect | null,
  ): Promise<RefundExecution> {
    const refund = payment.snapshot().refunds.find((r) => r.id === refundId);
    const chargeId = payment.providerChargeId;
    if (refund === undefined || chargeId === null) throw new Error(`Devolución ${refundId} inexistente`);
    const result = await this.gateway.refund({ chargeId, amountCents: refund.amountCents, reason });
    const paymentVersion = payment.version;
    const now = this.clock.now();
    switch (result.kind) {
      case 'unavailable':
        this.logger.warn(`Devolución ${refundId} sin respuesta de la pasarela: ${result.message}`);
        return 'pending';
      case 'failed':
        payment.failRefund(refundId, result.message, now);
        await this.payments.save(payment, paymentVersion);
        return 'failed';
      case 'succeeded':
        payment.completeRefund(refundId, result.refundId, now);
        await this.saveRefunded(payment, paymentVersion, effect, now, refundId);
        return 'succeeded';
    }
  }

  /**
   * Guarda una devolución confirmada y su efecto en el pedido (reintenta si el pedido cambió) y
   * avisa al cliente. Sin efecto (cobro duplicado devuelto solo) no hay correo.
   */
  async saveRefunded(
    payment: Payment,
    paymentVersion: number,
    effect: RefundEffect | null,
    now: Date,
    refundId: string,
  ): Promise<void> {
    if (effect === null) {
      await this.payments.save(payment, paymentVersion);
      return;
    }
    let order = effect.order;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      const orderVersion = order.version;
      must(
        order.recordRefund({
          refundedCents: payment.refundedCents,
          actor: effect.actor,
          reason: effect.reason,
          now,
        }),
      );
      if (effect.cancel) {
        must(order.cancel({ actor: effect.actor, reason: effect.reason, now }));
      }
      try {
        await this.payments.save(payment, paymentVersion, { order, expectedVersion: orderVersion });
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError)) throw error;
        // El pedido cambió (p. ej. el ERP lo movió): se recarga y se vuelve a registrar.
        order = await this.mustFindOrder(order.id);
        continue;
      }
      const refund = payment.snapshot().refunds.find((r) => r.id === refundId);
      if (refund !== undefined) {
        await this.notifications.refunded(
          order,
          { id: refund.id, amountCents: refund.amountCents, reason: refund.reason },
          effect.cancel,
        );
        if (refund.returnRequestId !== null) {
          this.events?.publish(new ReturnRefundSucceeded(refund.id, order.id, refund.returnRequestId, now));
        }
      }
      return;
    }
    throw new ConcurrencyConflictError('Order', order.id);
  }

  /** Registra el cargo que no corresponde como un pago aparte y lo devuelve completo. */
  private async refundStray(payment: Payment, order: Order, charge: ChargeDetails): Promise<Settlement> {
    const known = await this.payments.findByChargeId(charge.chargeId);
    if (known !== null) return { outcome: 'refunded', payment: known, order };
    this.logger.warn(
      `Cargo ${charge.chargeId} duplicado o por otro monto en el pedido ${order.id}: se devuelve`,
    );
    const now = this.clock.now();
    const method: PaymentMethod = payment.snapshot().method;
    const stray = PaymentAggregate.stray({ id: this.ids.next(), orderId: order.id, charge, method, now });
    const refundId = this.ids.next();
    must(
      stray.requestRefund({
        refundId,
        amountCents: charge.amountCents,
        reason: 'Cobro duplicado devuelto automáticamente',
        actor: SYSTEM,
        now,
      }),
    );
    await this.payments.save(stray, null);
    await this.executeRefund(stray, refundId, 'duplicado', null);
    return { outcome: 'refunded', payment: stray, order };
  }

  private async mustFindOrder(orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (order === null) throw new Error(`Pedido ${orderId} inexistente`);
    return order;
  }
}

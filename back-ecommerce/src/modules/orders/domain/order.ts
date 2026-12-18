import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, Money, splitTaxIncluded } from '@commerce/peru';

import { EmailAddress, PhoneNumber } from '../../customers/domain/contact';
import { type InvoiceDataInput, type InvoiceDataProps, validateInvoiceData } from './invoice-data';

/**
 * Pedido (doc 05): un **contrato** con lo que el cliente vio y aceptó. Copia (snapshot) los
 * productos, precios, descuentos prorrateados, IGV por línea, dirección, comprobante y envío, y
 * **nunca** se recalcula con datos actuales. Tres máquinas de estado separadas (pedido, pago,
 * preparación); la de preparación la mueve el ERP. Cada transición queda en el historial.
 */

export type OrderStatus = 'pending_payment' | 'confirmed' | 'completed' | 'cancelled';
export type OrderPaymentStatus =
  'pending' | 'paid' | 'partially_refunded' | 'refunded' | 'failed' | 'disputed';
export type FulfillmentStatus =
  | 'unfulfilled'
  | 'processing'
  | 'on_hold'
  | 'partially_shipped'
  | 'shipped'
  | 'delivered'
  | 'delivery_failed'
  | 'returned_to_sender';
export type TaxCategory = 'gravado' | 'exonerado' | 'inafecto';
export type ActorType = 'customer' | 'staff' | 'system';
export type PromotionClass = 'product' | 'order' | 'shipping';
export type RedemptionStatus = 'reserved' | 'confirmed' | 'released';

/** Minutos para pagar un pedido con tarjeta antes de que se cancele y libere los cupones (doc 04 §3). */
export const PAYMENT_WINDOW_MINUTES = 30;

export const ORDER_LIMITS = { customerName: 200, customerNote: 500, cancelReason: 250 } as const;

export interface Actor {
  readonly type: ActorType;
  /** Cliente o miembro del personal; null para el sistema o un invitado. */
  readonly id: string | null;
}

export interface OrderLineAdjustmentProps {
  readonly id: string;
  /** `line_promotion` = promoción de producto; `order_allocation` = parte prorrateada de una de pedido. */
  readonly source: 'line_promotion' | 'order_allocation' | 'manual';
  readonly promotionId: string | null;
  readonly couponCode: string | null;
  readonly amountCents: number;
  readonly description: string;
}

export interface OrderLineProps {
  readonly id: string;
  readonly position: number;
  readonly variantId: string | null;
  readonly productId: string | null;
  readonly sku: string;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly options: readonly { readonly name: string; readonly value: string }[];
  readonly imageUrl: string | null;
  readonly quantity: number;
  /** Con IGV. */
  readonly unitPriceCents: number;
  readonly lineSubtotalCents: number;
  readonly discountCents: number;
  /** Precio efectivo: subtotal − descuentos prorrateados. Base de comprobantes y reembolsos. */
  readonly totalCents: number;
  readonly taxCategory: TaxCategory;
  /** IGV contenido en `totalCents` (0 si no es gravado). */
  readonly taxCents: number;
  readonly isGift: boolean;
  readonly referenceUnitPriceCents: number | null;
  readonly adjustments: readonly OrderLineAdjustmentProps[];
}

/** Descuento de pedido o de envío ANTES de prorratear (trazabilidad, doc 03 §7). */
export interface OrderAdjustmentProps {
  readonly id: string;
  readonly scope: 'order' | 'shipping';
  readonly promotionId: string | null;
  readonly couponCode: string | null;
  readonly amountCents: number;
  readonly description: string;
}

export interface OrderAddressProps {
  readonly recipientName: string;
  readonly phone: string;
  readonly ubigeoCode: string;
  readonly department: string;
  readonly province: string;
  readonly district: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly reference: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
}

export interface OrderShippingLineProps {
  readonly methodId: string | null;
  readonly methodCode: string;
  readonly methodName: string;
  readonly zoneCode: string | null;
  /** Con IGV, antes de promociones. */
  readonly priceCents: number;
  readonly discountCents: number;
  readonly estimatedFrom: IsoDate | null;
  readonly estimatedTo: IsoDate | null;
}

export interface OrderTotals {
  readonly itemsSubtotalCents: number;
  /** Promociones de producto. */
  readonly itemsDiscountCents: number;
  /** Promociones de pedido (prorrateadas a las líneas). */
  readonly orderDiscountCents: number;
  readonly shippingCents: number;
  readonly shippingDiscountCents: number;
  /** IGV contenido en el total (líneas gravadas + envío). */
  readonly taxCents: number;
  readonly totalCents: number;
}

/** Canje de una promoción en el pedido: reservado al crearlo, confirmado al pagar, liberado si no. */
export interface OrderRedemptionProps {
  readonly promotionId: string;
  readonly couponCode: string | null;
  readonly discountCents: number;
  readonly status: RedemptionStatus;
}

export interface OrderEventProps {
  readonly id: string;
  readonly type: string;
  readonly fromStatus: string | null;
  readonly toStatus: string | null;
  readonly actor: Actor;
  readonly note: string | null;
  readonly visibleToCustomer: boolean;
  readonly occurredAt: Date;
}

export interface ClientContext {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface OrderProps {
  readonly id: string;
  /** Número legible (#10458), de una secuencia de la BD. */
  readonly number: number;
  readonly customerId: string | null;
  readonly cartId: string | null;
  readonly email: string;
  readonly phone: string;
  readonly customerName: string;
  readonly status: OrderStatus;
  readonly paymentStatus: OrderPaymentStatus;
  readonly fulfillmentStatus: FulfillmentStatus;
  readonly currency: 'PEN';
  readonly lines: readonly OrderLineProps[];
  readonly adjustments: readonly OrderAdjustmentProps[];
  readonly shippingAddress: OrderAddressProps;
  readonly invoice: InvoiceDataProps;
  readonly shippingLine: OrderShippingLineProps;
  readonly totals: OrderTotals;
  readonly redemptions: readonly OrderRedemptionProps[];
  readonly termsVersionId: string | null;
  readonly privacyVersionId: string | null;
  readonly customerNote: string | null;
  readonly client: ClientContext;
  readonly placedAt: Date;
  readonly expiresAt: Date | null;
  readonly paidAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
  readonly cancelledBy: ActorType | null;
  /** Cierre: entregado y vencido el plazo de devolución (doc 05 §3.1). */
  readonly completedAt: Date | null;
  readonly events: readonly OrderEventProps[];
  readonly version: number;
}

// ─── Entrada del checkout ─────────────────────────────────────────────────────

/** Descuento de una promoción en una línea, ya prorrateado por el motor. */
export interface CheckoutLineDiscount {
  readonly promotionId: string;
  readonly promotionClass: PromotionClass;
  readonly name: string;
  readonly couponCode: string | null;
  readonly amountCents: number;
}

export interface CheckoutLine {
  readonly variantId: string;
  readonly productId: string | null;
  readonly sku: string;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly options: readonly { readonly name: string; readonly value: string }[];
  readonly imageUrl: string | null;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly taxCategory: TaxCategory;
  readonly isGift: boolean;
  readonly discounts: readonly CheckoutLineDiscount[];
}

export interface CheckoutPromotion {
  readonly promotionId: string;
  readonly promotionClass: PromotionClass;
  readonly name: string;
  readonly couponCode: string | null;
  readonly discountCents: number;
}

export interface CheckoutShipping {
  readonly methodId: string;
  readonly methodCode: string;
  readonly methodName: string;
  readonly zoneCode: string | null;
  readonly priceCents: number;
  readonly discountCents: number;
  readonly estimatedFrom: IsoDate | null;
  readonly estimatedTo: IsoDate | null;
}

export interface PlaceOrderInput {
  readonly id: string;
  readonly number: number;
  readonly customerId: string | null;
  readonly cartId: string | null;
  readonly contact: { readonly email: string; readonly phone: string; readonly name: string };
  readonly lines: readonly CheckoutLine[];
  readonly promotions: readonly CheckoutPromotion[];
  readonly shipping: CheckoutShipping;
  /** Ya validada (Ubigeo existente, teléfono en E.164). */
  readonly shippingAddress: OrderAddressProps;
  readonly invoice: InvoiceDataInput;
  readonly igvRateBasisPoints: number;
  readonly termsVersionId: string | null;
  readonly privacyVersionId: string | null;
  readonly customerNote: string | null;
  readonly client: ClientContext;
  readonly now: Date;
  /** Minutos para pagar (política del ERP vigente); por defecto `PAYMENT_WINDOW_MINUTES`. */
  readonly paymentWindowMinutes?: number;
  /** Ids para las líneas, ajustes y eventos. */
  readonly nextId: () => string;
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

function igvOf(totalCents: number, category: TaxCategory, rateBasisPoints: number): number {
  if (category !== 'gravado' || totalCents === 0) return 0;
  return splitTaxIncluded(Money.cents(totalCents), rateBasisPoints).tax.cents;
}

const isNonNegativeInteger = (value: number) => Number.isSafeInteger(value) && value >= 0;

export class Order extends AggregateRoot {
  private newEvents: OrderEventProps[] = [];

  private constructor(private props: OrderProps) {
    super(props.id);
  }

  static restore(props: OrderProps): Order {
    return new Order(props);
  }

  /** Crea el pedido en `pending_payment` con todo congelado (doc 04 §3). */
  static place(input: PlaceOrderInput): Result<Order, DomainError> {
    if (input.lines.length === 0) return invalid('orders.empty', 'El pedido no tiene productos');

    const email = EmailAddress.create(input.contact.email);
    if (!email.ok) return email;
    const phone = PhoneNumber.create(input.contact.phone);
    if (!phone.ok) return phone;
    const customerName = input.contact.name.trim().replace(/\s+/g, ' ');
    if (customerName.length === 0 || customerName.length > ORDER_LIMITS.customerName) {
      return invalid('orders.invalid_customer_name', 'Escribe tu nombre (hasta 200 caracteres)');
    }
    const invoice = validateInvoiceData(input.invoice);
    if (!invoice.ok) return invoice;
    const note = (input.customerNote ?? '').trim();
    if (note.length > ORDER_LIMITS.customerNote) {
      return invalid('orders.invalid_note', 'La nota puede tener hasta 500 caracteres');
    }

    const classOf = new Map(input.promotions.map((p) => [p.promotionId, p.promotionClass]));
    const lines: OrderLineProps[] = [];
    let itemsSubtotal = 0;
    let itemsDiscount = 0;
    let orderDiscount = 0;
    let tax = 0;
    for (const [position, line] of input.lines.entries()) {
      const subtotal = line.unitPriceCents * line.quantity;
      const discount = line.discounts.reduce((sum, d) => sum + d.amountCents, 0);
      if (
        !Number.isSafeInteger(line.quantity) ||
        line.quantity <= 0 ||
        !isNonNegativeInteger(line.unitPriceCents) ||
        line.discounts.some((d) => !isNonNegativeInteger(d.amountCents)) ||
        discount > subtotal
      ) {
        return invalid('orders.invalid_line', 'Línea del pedido inválida', { sku: line.sku });
      }
      const total = subtotal - discount;
      const lineTax = igvOf(total, line.taxCategory, input.igvRateBasisPoints);
      const adjustments = line.discounts
        .filter((d) => d.amountCents > 0)
        .map((d): OrderLineAdjustmentProps => {
          const promotionClass = classOf.get(d.promotionId) ?? d.promotionClass;
          return {
            id: input.nextId(),
            source: promotionClass === 'product' ? 'line_promotion' : 'order_allocation',
            promotionId: d.promotionId,
            couponCode: d.couponCode,
            amountCents: d.amountCents,
            description: d.name.slice(0, 250),
          };
        });
      for (const adjustment of adjustments) {
        if (adjustment.source === 'line_promotion') itemsDiscount += adjustment.amountCents;
        else orderDiscount += adjustment.amountCents;
      }
      itemsSubtotal += subtotal;
      tax += lineTax;
      lines.push({
        id: input.nextId(),
        position,
        variantId: line.variantId,
        productId: line.productId,
        sku: line.sku,
        productTitle: line.productTitle,
        variantTitle: line.variantTitle,
        options: line.options,
        imageUrl: line.imageUrl,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        lineSubtotalCents: subtotal,
        discountCents: discount,
        totalCents: total,
        taxCategory: line.taxCategory,
        taxCents: lineTax,
        isGift: line.isGift,
        referenceUnitPriceCents: line.isGift ? line.unitPriceCents : null,
        adjustments,
      });
    }

    const { shipping } = input;
    if (
      !isNonNegativeInteger(shipping.priceCents) ||
      !isNonNegativeInteger(shipping.discountCents) ||
      shipping.discountCents > shipping.priceCents
    ) {
      return invalid('orders.invalid_shipping', 'Costo de envío inválido');
    }
    const shippingNet = shipping.priceCents - shipping.discountCents;
    // El envío es un servicio gravado (⚠️ confirmar con el contador), como en el carrito.
    tax += igvOf(shippingNet, 'gravado', input.igvRateBasisPoints);

    const adjustments: OrderAdjustmentProps[] = input.promotions
      .filter((p) => p.promotionClass !== 'product' && p.discountCents > 0)
      .map((p) => ({
        id: input.nextId(),
        scope: p.promotionClass === 'shipping' ? 'shipping' : 'order',
        promotionId: p.promotionId,
        couponCode: p.couponCode,
        amountCents: p.discountCents,
        description: p.name.slice(0, 250),
      }));

    const actor: Actor = { type: 'customer', id: input.customerId };
    const placed: OrderEventProps = {
      id: input.nextId(),
      type: 'order.placed',
      fromStatus: null,
      toStatus: 'pending_payment',
      actor,
      note: null,
      visibleToCustomer: true,
      occurredAt: input.now,
    };
    const order = new Order({
      id: input.id,
      number: input.number,
      customerId: input.customerId,
      cartId: input.cartId,
      email: email.value.value,
      phone: phone.value.value,
      customerName,
      status: 'pending_payment',
      paymentStatus: 'pending',
      fulfillmentStatus: 'unfulfilled',
      currency: 'PEN',
      lines,
      adjustments,
      shippingAddress: input.shippingAddress,
      invoice: invoice.value,
      shippingLine: {
        methodId: shipping.methodId,
        methodCode: shipping.methodCode,
        methodName: shipping.methodName,
        zoneCode: shipping.zoneCode,
        priceCents: shipping.priceCents,
        discountCents: shipping.discountCents,
        estimatedFrom: shipping.estimatedFrom,
        estimatedTo: shipping.estimatedTo,
      },
      totals: {
        itemsSubtotalCents: itemsSubtotal,
        itemsDiscountCents: itemsDiscount,
        orderDiscountCents: orderDiscount,
        shippingCents: shipping.priceCents,
        shippingDiscountCents: shipping.discountCents,
        taxCents: tax,
        totalCents: itemsSubtotal - itemsDiscount - orderDiscount + shippingNet,
      },
      redemptions: input.promotions
        .filter((p) => p.discountCents > 0)
        .map((p) => ({
          promotionId: p.promotionId,
          couponCode: p.couponCode,
          discountCents: p.discountCents,
          status: 'reserved' as const,
        })),
      termsVersionId: input.termsVersionId,
      privacyVersionId: input.privacyVersionId,
      customerNote: note.length === 0 ? null : note,
      client: input.client,
      placedAt: input.now,
      expiresAt: new Date(
        input.now.getTime() + (input.paymentWindowMinutes ?? PAYMENT_WINDOW_MINUTES) * 60_000,
      ),
      paidAt: null,
      cancelledAt: null,
      cancelReason: null,
      cancelledBy: null,
      completedAt: null,
      events: [placed],
      version: 0,
    });
    order.newEvents.push(placed);
    return ok(order);
  }

  // ─── Lectura ────────────────────────────────────────────────────────────────

  get placedAt(): Date {
    return this.props.placedAt;
  }

  get number(): number {
    return this.props.number;
  }
  get customerId(): string | null {
    return this.props.customerId;
  }
  get cartId(): string | null {
    return this.props.cartId;
  }
  get status(): OrderStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get expiresAt(): Date | null {
    return this.props.expiresAt;
  }
  get totals(): OrderTotals {
    return this.props.totals;
  }
  get redemptions(): readonly OrderRedemptionProps[] {
    return this.props.redemptions;
  }
  get paymentStatus(): OrderPaymentStatus {
    return this.props.paymentStatus;
  }
  get fulfillmentStatus(): FulfillmentStatus {
    return this.props.fulfillmentStatus;
  }

  snapshot(): OrderProps {
    return this.props;
  }

  /** Tras guardar en otra transacción (p. ej. la del pago): la próxima escritura espera esta versión. */
  persistedAs(version: number): void {
    this.props = { ...this.props, version };
    this.newEvents = [];
  }

  /** Eventos del historial creados desde que se cargó (el repositorio los inserta). */
  pendingEvents(): readonly OrderEventProps[] {
    return this.newEvents;
  }

  /** ¿Puede ver el pedido este cliente? (Los invitados se comprueban con el token de su carrito.) */
  belongsTo(customerId: string): boolean {
    return this.props.customerId === customerId;
  }

  // ─── Transiciones ───────────────────────────────────────────────────────────

  /**
   * Cancela un pedido **pendiente de pago** (no hubo cobro) o uno pagado **sin preparar y ya
   * devuelto por completo** (la devolución la hace `payments` antes). Libera los cupones; el stock
   * lo liberará el ERP en la fase 3.
   */
  cancel(input: { actor: Actor; reason: string; now: Date; eventType?: string }): Result<void, DomainError> {
    const refundedBeforeShipping =
      this.props.status === 'confirmed' &&
      this.props.fulfillmentStatus === 'unfulfilled' &&
      this.props.paymentStatus === 'refunded';
    if (this.props.status !== 'pending_payment' && !refundedBeforeShipping) {
      return err(
        DomainError.businessRule(
          'orders.cannot_cancel',
          this.props.status === 'cancelled'
            ? 'El pedido ya está cancelado'
            : 'Este pedido ya fue pagado: la cancelación con reembolso la gestiona atención al cliente',
          { status: this.props.status },
        ),
      );
    }
    const fromStatus = this.props.status;
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > ORDER_LIMITS.cancelReason) {
      return invalid('orders.invalid_cancel_reason', 'Indica el motivo (hasta 250 caracteres)');
    }
    this.props = {
      ...this.props,
      status: 'cancelled',
      cancelledAt: input.now,
      cancelReason: reason,
      cancelledBy: input.actor.type,
      redemptions: this.props.redemptions.map((r) =>
        r.status === 'released' ? r : { ...r, status: 'released' as const },
      ),
    };
    this.addEvent({
      type: input.eventType ?? 'order.cancelled',
      fromStatus,
      toStatus: 'cancelled',
      actor: input.actor,
      note: reason,
      visibleToCustomer: true,
      now: input.now,
    });
    return ok(undefined);
  }

  /** El plazo de pago venció: lo cancela el sistema (sin reembolso: no hubo cobro). */
  expire(now: Date): Result<void, DomainError> {
    if (
      this.props.status !== 'pending_payment' ||
      this.props.expiresAt === null ||
      this.props.expiresAt > now
    ) {
      return err(DomainError.businessRule('orders.not_expired', 'El pedido no está vencido'));
    }
    return this.cancel({
      actor: { type: 'system', id: null },
      reason: 'No se recibió el pago a tiempo',
      now,
      eventType: 'order.expired',
    });
  }

  /**
   * Pago aprobado (lo invocará `payments`): `pending_payment` → `confirmed`/`paid` y los canjes
   * reservados pasan a confirmados. Un pago que llega con el pedido ya cancelado se rechaza (el
   * módulo de pagos lo reembolsa).
   */
  markPaid(now: Date): Result<void, DomainError> {
    if (this.props.status !== 'pending_payment') {
      return err(
        DomainError.businessRule('orders.cannot_confirm', 'El pedido no está pendiente de pago', {
          status: this.props.status,
        }),
      );
    }
    this.props = {
      ...this.props,
      status: 'confirmed',
      paymentStatus: 'paid',
      paidAt: now,
      expiresAt: null,
      redemptions: this.props.redemptions.map((r) =>
        r.status === 'reserved' ? { ...r, status: 'confirmed' as const } : r,
      ),
    };
    this.addEvent({
      type: 'order.paid',
      fromStatus: 'pending_payment',
      toStatus: 'confirmed',
      actor: { type: 'system', id: null },
      note: null,
      visibleToCustomer: true,
      now,
    });
    return ok(undefined);
  }

  /**
   * Devolución hecha por `payments` (total acumulado devuelto): el estado del pago pasa a
   * devuelto parcial o totalmente. Un pago que llegó con el pedido ya cancelado y se devolvió
   * también se registra aquí.
   */
  recordRefund(input: {
    refundedCents: number;
    actor: Actor;
    reason: string;
    now: Date;
  }): Result<void, DomainError> {
    const refundable =
      this.props.paymentStatus === 'paid' ||
      this.props.paymentStatus === 'partially_refunded' ||
      this.props.status === 'cancelled';
    if (!refundable || input.refundedCents <= 0) {
      return err(
        DomainError.businessRule('orders.not_refundable', 'El pedido no tiene un pago que devolver', {
          paymentStatus: this.props.paymentStatus,
        }),
      );
    }
    const total = this.props.status === 'cancelled' ? input.refundedCents : this.props.totals.totalCents;
    const paymentStatus = input.refundedCents >= total ? 'refunded' : 'partially_refunded';
    this.props = { ...this.props, paymentStatus };
    this.addEvent({
      type: 'payment.refunded',
      fromStatus: null,
      toStatus: null,
      actor: input.actor,
      note: `${input.reason} (S/ ${(input.refundedCents / 100).toFixed(2)} devueltos en total)`,
      visibleToCustomer: true,
      now: input.now,
    });
    return ok(undefined);
  }

  /**
   * `payments` registró un contracargo: el pago queda objetado (solo lo ve el personal). Solo
   * sobre un pedido pagado (con o sin devoluciones parciales).
   */
  recordDispute(input: {
    amountCents: number;
    reason: string | null;
    actor: Actor;
    now: Date;
  }): Result<void, DomainError> {
    if (this.props.paymentStatus !== 'paid' && this.props.paymentStatus !== 'partially_refunded') {
      return err(
        DomainError.businessRule('orders.not_disputable', 'El pedido no tiene un pago que se pueda objetar', {
          paymentStatus: this.props.paymentStatus,
        }),
      );
    }
    this.props = { ...this.props, paymentStatus: 'disputed' };
    this.addEvent({
      type: 'payment.disputed',
      fromStatus: null,
      toStatus: null,
      actor: input.actor,
      note: `Contracargo por S/ ${(input.amountCents / 100).toFixed(2)}${input.reason === null ? '' : `: ${input.reason}`}`,
      visibleToCustomer: false,
      now: input.now,
    });
    return ok(undefined);
  }

  /**
   * Se resolvió el contracargo: ganado, el pago vuelve a como estaba; perdido, lo objetado cuenta
   * como devuelto. `returnedCents` = devoluciones confirmadas + contracargos perdidos.
   */
  recordDisputeResolution(input: {
    outcome: 'won' | 'lost';
    amountCents: number;
    returnedCents: number;
    actor: Actor;
    now: Date;
  }): Result<void, DomainError> {
    if (this.props.paymentStatus !== 'disputed') {
      return err(
        DomainError.businessRule('orders.not_disputed', 'El pedido no tiene un contracargo abierto', {
          paymentStatus: this.props.paymentStatus,
        }),
      );
    }
    const returned = input.returnedCents;
    const paymentStatus: OrderPaymentStatus =
      returned >= this.props.totals.totalCents ? 'refunded' : returned > 0 ? 'partially_refunded' : 'paid';
    this.props = { ...this.props, paymentStatus };
    const amount = `S/ ${(input.amountCents / 100).toFixed(2)}`;
    this.addEvent({
      type: `payment.dispute_${input.outcome}`,
      fromStatus: null,
      toStatus: null,
      actor: input.actor,
      note: input.outcome === 'won' ? `Contracargo ganado (${amount})` : `Contracargo perdido (${amount})`,
      visibleToCustomer: false,
      now: input.now,
    });
    return ok(undefined);
  }

  /**
   * Cierre del pedido (doc 05 §3.1): entregado y vencido el plazo de devolución. Lo decide el
   * Cron de `orders` (fecha límite, sin devoluciones abiertas); aquí solo se protege el estado:
   * pedido confirmado, todo entregado y sin un contracargo abierto.
   */
  complete(now: Date): Result<void, DomainError> {
    const s = this.props;
    if (s.status !== 'confirmed' || s.fulfillmentStatus !== 'delivered' || s.paymentStatus === 'disputed') {
      return err(
        DomainError.businessRule('orders.not_completable', 'El pedido no se puede cerrar todavía', {
          status: s.status,
          fulfillmentStatus: s.fulfillmentStatus,
          paymentStatus: s.paymentStatus,
        }),
      );
    }
    this.props = { ...s, status: 'completed', completedAt: now };
    this.addEvent({
      type: 'order.completed',
      fromStatus: 'confirmed',
      toStatus: 'completed',
      actor: { type: 'system', id: null },
      note: null,
      visibleToCustomer: true,
      now,
    });
    return ok(undefined);
  }

  /**
   * El ERP informó sus despachos (doc 05 §3.3): el estado de preparación se deriva de todos ellos
   * (`fulfillmentFromShipments`). Cada cambio queda en el historial, visible al cliente. true si
   * cambió.
   */
  updateFulfillment(status: FulfillmentStatus, now: Date): boolean {
    const fromStatus = this.props.fulfillmentStatus;
    if (status === fromStatus) return false;
    this.props = { ...this.props, fulfillmentStatus: status };
    this.addEvent({
      type: `fulfillment.${status}`,
      fromStatus,
      toStatus: status,
      actor: { type: 'system', id: null },
      note: null,
      visibleToCustomer: true,
      now,
    });
    return true;
  }

  private addEvent(event: {
    type: string;
    fromStatus: string | null;
    toStatus: string | null;
    actor: Actor;
    note: string | null;
    visibleToCustomer: boolean;
    now: Date;
  }): void {
    const props: OrderEventProps = {
      // Determinista y único dentro del pedido; el repositorio lo reemplaza por un UUID v7.
      id: `${this.props.id}:${this.props.events.length}`,
      type: event.type,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      actor: event.actor,
      note: event.note,
      visibleToCustomer: event.visibleToCustomer,
      occurredAt: event.now,
    };
    this.props = { ...this.props, events: [...this.props.events, props] };
    this.newEvents.push(props);
  }
}

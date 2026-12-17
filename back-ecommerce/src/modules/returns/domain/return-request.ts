import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

/**
 * Solicitud de devolución (RMA, doc 06 §3). El cliente elige líneas **entregadas** y unidades
 * dentro del plazo (30 días desde la entrega, doc 12 §6), un motivo del catálogo y, si quiere, un
 * comentario. El reembolso es el **precio efectivo prorrateado** de esas unidades (las promociones
 * no se recalculan) más el envío si la tienda paga el retorno (una sola vez por pedido).
 *
 * `requested` → `approved` (automática si el motivo es reponible; si no, la decide el personal) →
 * `inspected` (el ERP la recibió y revisó: `ReturnInspected`) → `resolved` (reembolsada).
 * También `rejected` (por el personal), `cancelled` (el cliente desiste antes de la aprobación) y
 * `rejected_after_inspection` (el ERP no aceptó nada: se le devuelve al cliente).
 */

export type ReturnStatus =
  | 'requested'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'inspected'
  | 'rejected_after_inspection'
  | 'resolved';
export type ItemCondition = 'resellable' | 'damaged' | 'defective';

/** Días calendario desde la entrega para pedir la devolución (doc 12 §6, decisión 5). */
export const RETURN_WINDOW_DAYS = 30;

export const RETURN_LIMITS = { items: 50, comment: 1000, rejectionReason: 250 } as const;

/** Estados que ya no ocupan unidades del pedido (se pueden volver a pedir). */
const RELEASED: readonly ReturnStatus[] = ['rejected', 'cancelled'];

export interface ReturnReason {
  readonly code: string;
  readonly name: string;
  readonly storePaysShipping: boolean;
  readonly restockable: boolean;
  readonly isDefect: boolean;
}

export interface ReturnItemProps {
  readonly id: string;
  readonly orderLineId: string;
  readonly sku: string;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly quantity: number;
  /** Lo que se reembolsa por estas unidades (con IGV). */
  readonly refundCents: number;
  /** IGV contenido en `refundCents` (para la nota de crédito). */
  readonly taxCents: number;
  readonly condition: ItemCondition | null;
  /** Resultado de la inspección: null mientras no llega. */
  readonly accepted: boolean | null;
  readonly inspectionNotes: string | null;
}

export interface ReturnRequestProps {
  readonly id: string;
  readonly number: number;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly customerId: string | null;
  readonly customerName: string;
  readonly email: string;
  readonly status: ReturnStatus;
  readonly reason: ReturnReason;
  readonly comment: string | null;
  readonly items: readonly ReturnItemProps[];
  readonly shippingRefundCents: number;
  readonly shippingTaxCents: number;
  readonly estimatedRefundCents: number;
  readonly approvedRefundCents: number | null;
  readonly approvedAt: Date | null;
  readonly approvedByStaffId: string | null;
  readonly rejectionReason: string | null;
  readonly rejectedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly receiptNumber: string | null;
  readonly receivedAt: Date | null;
  readonly inspectedAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
}

// ─── Lo que se puede devolver de un pedido ──────────────────────────────────

/** Línea del pedido con lo necesario para devolverla (precio efectivo e IGV congelados). */
export interface ReturnableOrderLine {
  readonly id: string;
  readonly sku: string;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly quantity: number;
  readonly totalCents: number;
  readonly taxCents: number;
  readonly isGift: boolean;
}

export interface ReturnableOrder {
  readonly id: string;
  readonly number: number;
  readonly customerId: string | null;
  readonly customerName: string;
  readonly email: string;
  /** Pagado y no cancelado (los reembolsos parciales no lo impiden). */
  readonly paid: boolean;
  readonly lines: readonly ReturnableOrderLine[];
  /** Envío cobrado (precio − descuento) y su IGV. */
  readonly shippingNetCents: number;
  readonly shippingTaxCents: number;
}

/** Despacho entregado (proyección de `ShipmentDelivered`). */
export interface DeliveredShipment {
  readonly deliveredAt: Date;
  readonly items: readonly { readonly orderLineId: string; readonly quantity: number }[];
}

export type NotReturnableReason = 'gift' | 'not_delivered' | 'window_expired' | 'already_returned';

export interface ReturnableLine {
  readonly orderLineId: string;
  readonly sku: string;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly deliveredQuantity: number;
  /** Unidades en devoluciones vigentes (todas salvo las rechazadas o canceladas). */
  readonly returnedQuantity: number;
  readonly returnableQuantity: number;
  /** Último día para pedirla (fecha de Lima), si ya se entregó. */
  readonly deadline: IsoDate | null;
  readonly notReturnableReason: NotReturnableReason | null;
}

const addDays = (date: IsoDate, days: number): IsoDate =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Unidades ya comprometidas por línea en las devoluciones vigentes del pedido. */
function committedUnits(previous: readonly ReturnRequest[]): Map<string, number> {
  const units = new Map<string, number>();
  for (const request of previous) {
    if (RELEASED.includes(request.status)) continue;
    for (const item of request.snapshot().items) {
      units.set(item.orderLineId, (units.get(item.orderLineId) ?? 0) + item.quantity);
    }
  }
  return units;
}

/**
 * Qué se puede devolver hoy de cada línea: lo entregado, dentro del plazo (desde la última entrega
 * de esa línea), menos lo que ya está en otra devolución. Los regalos no se devuelven solos.
 */
export function returnableLines(
  order: ReturnableOrder,
  shipments: readonly DeliveredShipment[],
  previous: readonly ReturnRequest[],
  now: Date,
): ReturnableLine[] {
  const today = limaDate(now);
  const committed = committedUnits(previous);
  return order.lines.map((line) => {
    let delivered = 0;
    let lastDelivery: Date | null = null;
    for (const shipment of shipments) {
      const item = shipment.items.find((candidate) => candidate.orderLineId === line.id);
      if (item === undefined) continue;
      delivered += item.quantity;
      if (lastDelivery === null || shipment.deliveredAt > lastDelivery) lastDelivery = shipment.deliveredAt;
    }
    delivered = Math.min(delivered, line.quantity);
    const returned = committed.get(line.id) ?? 0;
    const deadline = lastDelivery === null ? null : addDays(limaDate(lastDelivery), RETURN_WINDOW_DAYS);
    const reason: NotReturnableReason | null = line.isGift
      ? 'gift'
      : delivered === 0 || deadline === null
        ? 'not_delivered'
        : today > deadline
          ? 'window_expired'
          : delivered - returned <= 0
            ? 'already_returned'
            : null;
    return {
      orderLineId: line.id,
      sku: line.sku,
      productTitle: line.productTitle,
      variantTitle: line.variantTitle,
      deliveredQuantity: delivered,
      returnedQuantity: returned,
      returnableQuantity: reason === null ? delivered - returned : 0,
      deadline,
      notReturnableReason: reason,
    };
  });
}

/**
 * Parte de un monto que toca a las unidades `from+1 … from+count` de una línea de `quantity`
 * unidades, repartido en partes iguales por resto mayor (las primeras unidades llevan el céntimo
 * extra). Acumulativo: devolver por partes suma exactamente lo mismo que devolver todo junto.
 */
export function unitsShare(totalCents: number, quantity: number, from: number, count: number): number {
  const cumulative = (units: number) => {
    const base = Math.floor(totalCents / quantity);
    const remainder = totalCents - base * quantity;
    return base * units + Math.min(units, remainder);
  };
  return cumulative(from + count) - cumulative(from);
}

export interface RequestReturnInput {
  readonly id: string;
  readonly number: number;
  readonly order: ReturnableOrder;
  readonly shipments: readonly DeliveredShipment[];
  readonly previous: readonly ReturnRequest[];
  readonly reason: ReturnReason;
  readonly items: readonly { readonly orderLineId: string; readonly quantity: number }[];
  readonly comment: string | null;
  /** Ids para los ítems, en el mismo orden. */
  readonly itemIds: readonly string[];
  readonly now: Date;
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));
const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.conflict(code, message, details));

export class ReturnRequest extends AggregateRoot {
  private constructor(private props: ReturnRequestProps) {
    super(props.id);
  }

  static restore(props: ReturnRequestProps): ReturnRequest {
    return new ReturnRequest(props);
  }

  /**
   * Nueva solicitud. Se aprueba sola si el motivo es reponible (talla, cambio de opinión, producto
   * equivocado, demora); un defecto o un daño lo revisa el personal (doc 06 §3.1 paso 2).
   */
  static request(input: RequestReturnInput): Result<ReturnRequest, DomainError> {
    const { order } = input;
    if (!order.paid) {
      return err(
        DomainError.businessRule(
          'returns.order_not_returnable',
          'Solo se devuelven productos de pedidos pagados',
        ),
      );
    }
    if (input.items.length === 0 || input.items.length > RETURN_LIMITS.items) {
      return invalid('returns.invalid_items', 'Elige al menos un producto para devolver');
    }
    const comment = input.comment?.trim().replace(/\s+/g, ' ') ?? '';
    if (comment.length > RETURN_LIMITS.comment) {
      return invalid(
        'returns.invalid_comment',
        `El comentario admite hasta ${RETURN_LIMITS.comment} caracteres`,
      );
    }
    if (comment.length === 0 && (input.reason.isDefect || !input.reason.restockable)) {
      return invalid('returns.comment_required', 'Cuéntanos qué pasó con el producto');
    }

    const returnable = new Map(
      returnableLines(order, input.shipments, input.previous, input.now).map((line) => [
        line.orderLineId,
        line,
      ]),
    );
    const committed = committedUnits(input.previous);
    const seen = new Set<string>();
    const items: ReturnItemProps[] = [];
    for (const [index, requested] of input.items.entries()) {
      const line = order.lines.find((candidate) => candidate.id === requested.orderLineId);
      const status = returnable.get(requested.orderLineId);
      if (line === undefined || status === undefined) {
        return invalid('returns.line_not_found', 'Ese producto no es parte del pedido', { item: index + 1 });
      }
      if (seen.has(line.id)) {
        return invalid('returns.duplicate_line', 'Un producto aparece dos veces: júntalo en uno', {
          item: index + 1,
        });
      }
      seen.add(line.id);
      if (status.notReturnableReason !== null) {
        return err(
          DomainError.businessRule('returns.line_not_returnable', notReturnableMessage(status), {
            orderLineId: line.id,
            reason: status.notReturnableReason,
            deadline: status.deadline,
          }),
        );
      }
      if (
        !Number.isInteger(requested.quantity) ||
        requested.quantity <= 0 ||
        requested.quantity > status.returnableQuantity
      ) {
        return invalid(
          'returns.invalid_quantity',
          `Puedes devolver hasta ${status.returnableQuantity} unidades`,
          {
            orderLineId: line.id,
            returnableQuantity: status.returnableQuantity,
          },
        );
      }
      const id = input.itemIds[index];
      if (id === undefined) throw new Error('Falta el id de un ítem');
      const from = committed.get(line.id) ?? 0;
      items.push({
        id,
        orderLineId: line.id,
        sku: line.sku,
        productTitle: line.productTitle,
        variantTitle: line.variantTitle,
        quantity: requested.quantity,
        refundCents: unitsShare(line.totalCents, line.quantity, from, requested.quantity),
        taxCents: unitsShare(line.taxCents, line.quantity, from, requested.quantity),
        condition: null,
        accepted: null,
        inspectionNotes: null,
      });
    }

    // El envío se devuelve una sola vez y solo si la tienda paga el retorno (doc 06 §3.4).
    const shippingAlreadyRefunded = input.previous.some(
      (request) => !RELEASED.includes(request.status) && request.snapshot().shippingRefundCents > 0,
    );
    const refundsShipping =
      input.reason.storePaysShipping && !shippingAlreadyRefunded && order.shippingNetCents > 0;
    const shippingRefundCents = refundsShipping ? order.shippingNetCents : 0;
    const shippingTaxCents = refundsShipping ? order.shippingTaxCents : 0;
    const autoApprove = input.reason.restockable;
    return ok(
      new ReturnRequest({
        id: input.id,
        number: input.number,
        orderId: order.id,
        orderNumber: order.number,
        customerId: order.customerId,
        customerName: order.customerName,
        email: order.email,
        status: autoApprove ? 'approved' : 'requested',
        reason: input.reason,
        comment: comment.length > 0 ? comment : null,
        items,
        shippingRefundCents,
        shippingTaxCents,
        estimatedRefundCents: items.reduce((sum, item) => sum + item.refundCents, 0) + shippingRefundCents,
        approvedRefundCents: null,
        approvedAt: autoApprove ? input.now : null,
        approvedByStaffId: null,
        rejectionReason: null,
        rejectedAt: null,
        cancelledAt: null,
        receiptNumber: null,
        receivedAt: null,
        inspectedAt: null,
        resolvedAt: null,
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  get status(): ReturnStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get orderId(): string {
    return this.props.orderId;
  }

  snapshot(): ReturnRequestProps {
    return this.props;
  }

  /** Lo guardó el repositorio con esta versión. */
  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  belongsTo(customerId: string): boolean {
    return this.props.customerId === customerId;
  }

  /** El personal la aprueba (motivos que no se aprueban solos: defecto o daño). */
  approve(staffId: string, now: Date): Result<void, DomainError> {
    if (this.props.status !== 'requested') return this.notPending();
    this.props = { ...this.props, status: 'approved', approvedAt: now, approvedByStaffId: staffId };
    return ok(undefined);
  }

  /** El personal la rechaza con un motivo que se le comunica al cliente. */
  reject(staffId: string, reason: string, now: Date): Result<void, DomainError> {
    if (this.props.status !== 'requested') return this.notPending();
    const trimmed = reason.trim().replace(/\s+/g, ' ');
    if (trimmed.length < 3 || trimmed.length > RETURN_LIMITS.rejectionReason) {
      return invalid(
        'returns.invalid_rejection_reason',
        'Indica el motivo del rechazo (hasta 250 caracteres)',
      );
    }
    this.props = {
      ...this.props,
      status: 'rejected',
      rejectionReason: trimmed,
      rejectedAt: now,
      approvedByStaffId: staffId,
    };
    return ok(undefined);
  }

  /** El cliente desiste mientras espera la revisión (aprobada, el ERP ya la espera). */
  cancel(now: Date): Result<void, DomainError> {
    if (this.props.status !== 'requested') {
      return conflict('returns.not_cancellable', 'La devolución ya fue revisada: escríbenos para desistir', {
        status: this.props.status,
      });
    }
    this.props = { ...this.props, status: 'cancelled', cancelledAt: now };
    return ok(undefined);
  }

  /**
   * Resultado de la inspección del ERP (`ReturnInspected`): debe traer exactamente las líneas y
   * unidades de la solicitud. Se reembolsa lo aceptado y, si se aceptó algo, el envío. false si
   * ya estaba inspeccionada (evento repetido).
   */
  inspect(input: {
    readonly receiptNumber: string;
    readonly receivedAt: Date;
    readonly inspectedAt: Date;
    readonly items: readonly {
      readonly orderLineId: string;
      readonly quantity: number;
      readonly condition: ItemCondition;
      readonly accepted: boolean;
      readonly notes: string | null;
    }[];
  }): Result<boolean, DomainError> {
    if (this.props.inspectedAt !== null) return ok(false);
    if (this.props.status !== 'approved') {
      return conflict('returns.not_approved', 'La devolución no está aprobada', {
        status: this.props.status,
      });
    }
    const byLine = new Map(input.items.map((item) => [item.orderLineId, item]));
    const matches =
      byLine.size === this.props.items.length &&
      input.items.length === this.props.items.length &&
      this.props.items.every((item) => byLine.get(item.orderLineId)?.quantity === item.quantity);
    if (!matches) {
      return invalid(
        'returns.inspection_mismatch',
        'La inspección no corresponde a los productos de la devolución',
      );
    }
    const items = this.props.items.map((item) => {
      const result = byLine.get(item.orderLineId)!;
      return {
        ...item,
        condition: result.condition,
        accepted: result.accepted,
        inspectionNotes: result.notes?.trim().slice(0, 500) || null,
      };
    });
    const accepted = items.filter((item) => item.accepted);
    const approvedRefundCents =
      accepted.reduce((sum, item) => sum + item.refundCents, 0) +
      (accepted.length > 0 ? this.props.shippingRefundCents : 0);
    this.props = {
      ...this.props,
      items,
      receiptNumber: input.receiptNumber,
      receivedAt: input.receivedAt,
      inspectedAt: input.inspectedAt,
      approvedRefundCents,
      // Sin nada que devolver no hay reembolso: se cierra aquí.
      status:
        accepted.length === 0
          ? 'rejected_after_inspection'
          : approvedRefundCents === 0
            ? 'resolved'
            : 'inspected',
      resolvedAt: accepted.length > 0 && approvedRefundCents === 0 ? input.inspectedAt : null,
    };
    return ok(true);
  }

  /** El reembolso quedó confirmado por la pasarela. false si ya estaba resuelta. */
  resolve(now: Date): Result<boolean, DomainError> {
    if (this.props.status === 'resolved') return ok(false);
    if (this.props.status !== 'inspected') {
      return conflict('returns.not_inspected', 'La devolución aún no fue recibida e inspeccionada', {
        status: this.props.status,
      });
    }
    this.props = { ...this.props, status: 'resolved', resolvedAt: now };
    return ok(true);
  }

  /** Lo que se reembolsa de cada línea aceptada (para la nota de crédito). */
  acceptedItems(): readonly ReturnItemProps[] {
    return this.props.items.filter((item) => item.accepted === true);
  }

  private notPending(): Result<never, DomainError> {
    return conflict('returns.not_pending', 'La devolución ya fue revisada', { status: this.props.status });
  }
}

function notReturnableMessage(line: ReturnableLine): string {
  switch (line.notReturnableReason) {
    case 'gift':
      return `${line.productTitle} es un regalo de la promoción: no se devuelve por separado`;
    case 'not_delivered':
      return `${line.productTitle} aún no fue entregado`;
    case 'window_expired':
      return `El plazo para devolver ${line.productTitle} venció el ${line.deadline?.split('-').reverse().join('/')}`;
    default:
      return `${line.productTitle} ya está en otra devolución`;
  }
}

import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Despacho físico de un pedido de venta (doc 05 §5–6.5): sale del almacén con la salida por venta
 * y llega al cliente. Hoy el seguimiento es **manual** desde el ERP (sin API de courier): se
 * despacha y se registra la entrega. Cada cambio sube la `version`, que el e-commerce usa para
 * descartar fotos atrasadas.
 */

export type ShipmentStatus =
  | 'pending'
  | 'picking'
  | 'packed'
  | 'dispatched'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'delivery_failed'
  | 'returned_to_sender'
  | 'cancelled';

export const SHIPMENT_LIMITS = { receivedBy: 120 } as const;

/** Estados en los que el paquete está en camino y se puede registrar la entrega. */
const ON_THE_WAY: ReadonlySet<ShipmentStatus> = new Set(['dispatched', 'in_transit', 'out_for_delivery']);

export interface ShipmentCarrier {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface ShipmentItem {
  readonly salesOrderLineId: string;
  /** Id de la línea en el pedido de origen (e-commerce). */
  readonly externalLineId: string;
  readonly sku: string;
  readonly quantity: number;
}

export interface ShipmentProps {
  readonly id: string;
  /** `WEB-10004-1`. */
  readonly number: string;
  readonly salesOrderId: string;
  readonly warehouseId: string;
  readonly status: ShipmentStatus;
  readonly carrier: ShipmentCarrier | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
  readonly estimatedFrom: string | null;
  readonly estimatedTo: string | null;
  readonly dispatchedAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly receivedBy: string | null;
  readonly items: readonly ShipmentItem[];
  readonly version: number;
}

export class Shipment {
  private constructor(private props: ShipmentProps) {}

  static restore(props: ShipmentProps): Shipment {
    return new Shipment(props);
  }

  /** El paquete salió del almacén ahora (la salida por venta ya se contabilizó). */
  static dispatched(input: {
    id: string;
    number: string;
    salesOrderId: string;
    warehouseId: string;
    carrier: ShipmentCarrier | null;
    trackingNumber: string | null;
    trackingUrl: string | null;
    estimatedFrom: string | null;
    estimatedTo: string | null;
    items: readonly ShipmentItem[];
    now: Date;
  }): Shipment {
    if (input.items.length === 0) throw new Error('Un despacho necesita al menos un ítem');
    return new Shipment({
      id: input.id,
      number: input.number,
      salesOrderId: input.salesOrderId,
      warehouseId: input.warehouseId,
      status: 'dispatched',
      carrier: input.carrier,
      trackingNumber: input.trackingNumber,
      trackingUrl: input.trackingUrl,
      estimatedFrom: input.estimatedFrom,
      estimatedTo: input.estimatedTo,
      dispatchedAt: input.now,
      deliveredAt: null,
      receivedBy: null,
      items: input.items,
      version: 0,
    });
  }

  get id(): string {
    return this.props.id;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): ShipmentProps {
    return this.props;
  }

  /**
   * El cliente recibió el paquete. La fecha no puede ser futura ni anterior al despacho; quien
   * recibió es opcional (prueba de entrega).
   */
  markDelivered(input: {
    deliveredAt: Date;
    receivedBy: string | null;
    now: Date;
  }): Result<void, DomainError> {
    if (this.props.status === 'delivered') {
      return err(
        DomainError.conflict('sales.shipment_already_delivered', 'El despacho ya figura como entregado', {
          deliveredAt: this.props.deliveredAt?.toISOString() ?? null,
        }),
      );
    }
    const dispatchedAt = this.props.dispatchedAt;
    if (!ON_THE_WAY.has(this.props.status) || dispatchedAt === null) {
      return err(
        DomainError.businessRule('sales.shipment_not_on_the_way', 'El despacho no está en camino', {
          status: this.props.status,
        }),
      );
    }
    if (input.deliveredAt > input.now || input.deliveredAt < dispatchedAt) {
      return err(
        DomainError.validation(
          'sales.invalid_delivery_date',
          'La fecha de entrega no puede ser futura ni anterior al despacho',
          { dispatchedAt: dispatchedAt.toISOString() },
        ),
      );
    }
    const receivedBy = input.receivedBy?.trim() ?? '';
    if (receivedBy.length > SHIPMENT_LIMITS.receivedBy) {
      return err(
        DomainError.validation(
          'sales.invalid_received_by',
          'El nombre de quien recibe es muy largo (máx. 120)',
        ),
      );
    }
    this.props = {
      ...this.props,
      status: 'delivered',
      deliveredAt: input.deliveredAt,
      receivedBy: receivedBy.length > 0 ? receivedBy : null,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }
}

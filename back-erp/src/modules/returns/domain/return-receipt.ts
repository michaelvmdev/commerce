import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { type StaffRef, type StockStatus } from '../../inventory/domain/inventory-document';

/** Estado en que llega cada unidad (lo declara quien inspecciona). */
export const ITEM_CONDITIONS = ['resellable', 'damaged', 'defective'] as const;
export type ItemCondition = (typeof ITEM_CONDITIONS)[number];

/** A dónde va lo aceptado (doc 13 §10.2). Lo rechazado no se mueve: vuelve al cliente. */
export const DESTINATIONS = ['stock', 'quarantine', 'scrap', 'supplier'] as const;
export type Destination = (typeof DESTINATIONS)[number];

/** Estado del stock en que entra cada destino (lo de proveedor espera en cuarentena). */
export const DESTINATION_STATUS: Record<Destination, StockStatus> = {
  stock: 'available',
  quarantine: 'quarantine',
  scrap: 'damaged',
  supplier: 'quarantine',
};

export type ReceiptStatus = 'awaiting' | 'inspected';

export const RECEIPT_LIMITS = { notes: 500 } as const;

export interface ReturnReason {
  readonly code: string;
  readonly name: string;
  readonly restockable: boolean;
  readonly isDefect: boolean;
}

export interface ReceiptItem {
  readonly id: string;
  readonly salesOrderLineId: string;
  /** Id de la línea del pedido de la tienda (para `ReturnInspected`). */
  readonly externalLineId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly productName: string;
  readonly quantity: number;
  /** Lo que la tienda estimó reembolsar por estas unidades (referencia; con IGV). */
  readonly requestedRefundCents: number;
  /** Costo unitario sin IGV con el que salió (céntimos, con decimales); null si no se despachó. */
  readonly unitCostCents: number | null;
  readonly condition: ItemCondition | null;
  readonly destination: Destination | null;
  readonly accepted: boolean | null;
  readonly notes: string | null;
}

export interface ReturnReceiptProps {
  readonly id: string;
  /** `DEV-<número de la devolución en la tienda>`. */
  readonly number: string;
  readonly externalReturnId: string;
  readonly externalReturnNumber: number;
  readonly externalOrderId: string;
  readonly salesOrderId: string;
  readonly salesOrderNumber: string;
  readonly warehouseId: string;
  readonly status: ReceiptStatus;
  readonly reason: ReturnReason;
  readonly customerComment: string | null;
  readonly customer: { readonly name: string; readonly email: string };
  readonly approvedAt: Date;
  readonly receivedAt: Date | null;
  readonly inspectedAt: Date | null;
  readonly inspectedBy: StaffRef | null;
  readonly inventoryDocumentId: string | null;
  readonly items: readonly ReceiptItem[];
  readonly createdAt: Date;
  readonly version: number;
}

/** Línea del pedido de venta que se puede devolver (lo despachado y aún no devuelto). */
export interface ReturnableSalesLine {
  readonly id: string;
  readonly externalLineId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly productName: string;
  readonly returnableQuantity: number;
  readonly unitCostCents: number | null;
  /** Almacén del que salió (el del despacho). */
  readonly warehouseId: string | null;
}

export interface ReturnSource {
  readonly salesOrderId: string;
  readonly salesOrderNumber: string;
  readonly lines: readonly ReturnableSalesLine[];
}

/** Lo que trae `ReturnRequested@1` (solo lo que usa la recepción). */
export interface ReturnRequestedInput {
  readonly returnId: string;
  readonly returnNumber: number;
  readonly orderId: string;
  readonly reason: ReturnReason;
  readonly comment: string | null;
  readonly customer: { readonly name: string; readonly email: string };
  readonly items: readonly {
    readonly orderLineId: string;
    readonly quantity: number;
    readonly refundCents: number;
  }[];
  readonly approvedAt: Date;
}

export interface InspectionInput {
  readonly receivedAt: Date | null;
  readonly items: readonly {
    readonly itemId: string;
    readonly condition: ItemCondition;
    readonly accepted: boolean;
    readonly destination: Destination | null;
    readonly notes: string | null;
  }[];
  readonly by: StaffRef;
  readonly now: Date;
}

/** Línea del documento `customer_return`: un SKU por estado, al costo promedio de lo que salió. */
export interface RestockLine {
  readonly variantId: string;
  readonly toStatus: StockStatus;
  readonly quantity: number;
  readonly unitCostCents: number;
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

/**
 * Recepción de una devolución del e-commerce (doc 06 §3, doc 13 §10.2): nace con `ReturnRequested`
 * esperando el producto y se inspecciona en el almacén. Lo aceptado vuelve al stock (documento
 * `customer_return` al costo con que salió) y la tienda recibe `ReturnInspected` para reembolsar.
 * La inspección es única: un error se corrige con un ajuste de inventario.
 */
export class ReturnReceipt {
  private constructor(private props: ReturnReceiptProps) {}

  static rehydrate(props: ReturnReceiptProps): ReturnReceipt {
    return new ReturnReceipt(props);
  }

  static fromEcommerce(input: {
    readonly id: string;
    readonly itemIds: readonly string[];
    readonly request: ReturnRequestedInput;
    readonly source: ReturnSource;
    readonly now: Date;
  }): Result<ReturnReceipt, DomainError> {
    const { request, source } = input;
    if (request.items.length === 0) {
      return invalid('returns.invalid_items', 'La devolución no trae productos');
    }
    const items: ReceiptItem[] = [];
    for (const [index, item] of request.items.entries()) {
      const id = input.itemIds[index];
      if (id === undefined) throw new Error('Falta el id de un ítem');
      const line = source.lines.find((candidate) => candidate.externalLineId === item.orderLineId);
      if (line === undefined) {
        return invalid('returns.line_not_found', 'Una línea de la devolución no está en el pedido de venta', {
          orderLineId: item.orderLineId,
        });
      }
      if (items.some((existing) => existing.salesOrderLineId === line.id)) {
        return invalid('returns.duplicate_line', `${line.sku} aparece dos veces en la devolución`);
      }
      if (!Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > line.returnableQuantity) {
        return invalid(
          'returns.quantity_exceeds_shipped',
          `De ${line.sku} solo se puede devolver lo despachado`,
          {
            sku: line.sku,
            returnable: line.returnableQuantity,
          },
        );
      }
      items.push({
        id,
        salesOrderLineId: line.id,
        externalLineId: line.externalLineId,
        variantId: line.variantId,
        sku: line.sku,
        productName: line.productName,
        quantity: item.quantity,
        requestedRefundCents: item.refundCents,
        unitCostCents: line.unitCostCents,
        condition: null,
        destination: null,
        accepted: null,
        notes: null,
      });
    }
    // Vuelve al almacén del que salió la primera línea (el resto, normalmente, del mismo).
    const warehouseId = source.lines.find((line) => line.id === items[0]?.salesOrderLineId)?.warehouseId;
    if (warehouseId === null || warehouseId === undefined) {
      return err(
        DomainError.conflict(
          'returns.not_shipped',
          'El pedido aún no registra el despacho de esos productos',
        ),
      );
    }
    const comment = request.comment?.trim() ?? '';
    return ok(
      new ReturnReceipt({
        id: input.id,
        number: `DEV-${request.returnNumber}`,
        externalReturnId: request.returnId,
        externalReturnNumber: request.returnNumber,
        externalOrderId: request.orderId,
        salesOrderId: source.salesOrderId,
        salesOrderNumber: source.salesOrderNumber,
        warehouseId,
        status: 'awaiting',
        reason: { ...request.reason },
        customerComment: comment.length > 0 ? comment.slice(0, 1000) : null,
        customer: { name: request.customer.name, email: request.customer.email },
        approvedAt: request.approvedAt,
        receivedAt: null,
        inspectedAt: null,
        inspectedBy: null,
        inventoryDocumentId: null,
        items,
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }

  get status(): ReceiptStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): ReturnReceiptProps {
    return this.props;
  }

  /** Resultado de la inspección: estado y destino de cada ítem; lo rechazado exige una nota. */
  inspect(input: InspectionInput): Result<void, DomainError> {
    if (this.props.status !== 'awaiting') {
      return err(DomainError.conflict('returns.already_inspected', 'Esta devolución ya fue inspeccionada'));
    }
    const ids = new Set(input.items.map((item) => item.itemId));
    if (
      ids.size !== input.items.length ||
      input.items.length !== this.props.items.length ||
      this.props.items.some((item) => !ids.has(item.id))
    ) {
      return invalid('returns.inspection_incomplete', 'Indica el resultado de cada producto una sola vez');
    }
    const receivedAt = input.receivedAt ?? input.now;
    if (receivedAt > input.now || receivedAt < this.props.approvedAt) {
      return invalid(
        'returns.invalid_received_at',
        'La fecha de recepción no puede ser futura ni anterior a la aprobación',
      );
    }
    const items: ReceiptItem[] = [];
    for (const item of this.props.items) {
      const result = input.items.find((candidate) => candidate.itemId === item.id)!;
      if (!ITEM_CONDITIONS.includes(result.condition)) {
        return invalid('returns.invalid_condition', `Indica el estado de ${item.sku}`);
      }
      const notes = result.notes?.trim().replace(/\s+/g, ' ') ?? '';
      if (notes.length > RECEIPT_LIMITS.notes) {
        return invalid('returns.invalid_notes', `Las notas admiten hasta ${RECEIPT_LIMITS.notes} caracteres`);
      }
      if (result.accepted) {
        if (result.destination === null || !DESTINATIONS.includes(result.destination)) {
          return invalid('returns.destination_required', `Indica a dónde va ${item.sku}`, { sku: item.sku });
        }
        if (result.destination === 'stock' && result.condition !== 'resellable') {
          return invalid('returns.not_resellable', `${item.sku} no vuelve a la venta si no está revendible`, {
            sku: item.sku,
          });
        }
        if (item.unitCostCents === null) {
          return err(
            DomainError.businessRule(
              'returns.cost_missing',
              `No se conoce el costo con el que salió ${item.sku}`,
              {
                sku: item.sku,
              },
            ),
          );
        }
      } else if (notes.length < 3) {
        return invalid('returns.rejection_notes_required', `Explica por qué no se acepta ${item.sku}`, {
          sku: item.sku,
        });
      }
      items.push({
        ...item,
        condition: result.condition,
        accepted: result.accepted,
        destination: result.accepted ? result.destination : null,
        notes: notes.length > 0 ? notes : null,
      });
    }
    this.props = {
      ...this.props,
      status: 'inspected',
      receivedAt,
      inspectedAt: input.now,
      inspectedBy: input.by,
      items,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Lo aceptado agrupado por SKU y estado de destino, al costo promedio ponderado (redondeado). */
  restockLines(): RestockLine[] {
    const groups = new Map<
      string,
      { variantId: string; toStatus: StockStatus; quantity: number; cost: number }
    >();
    for (const item of this.props.items) {
      if (item.accepted !== true || item.destination === null || item.unitCostCents === null) continue;
      const toStatus = DESTINATION_STATUS[item.destination];
      const key = `${item.variantId}|${toStatus}`;
      const group = groups.get(key) ?? { variantId: item.variantId, toStatus, quantity: 0, cost: 0 };
      group.quantity += item.quantity;
      group.cost += item.unitCostCents * item.quantity;
      groups.set(key, group);
    }
    return [...groups.values()]
      .sort((a, b) => `${a.variantId}|${a.toStatus}`.localeCompare(`${b.variantId}|${b.toStatus}`))
      .map((group) => ({
        variantId: group.variantId,
        toStatus: group.toStatus,
        quantity: group.quantity,
        unitCostCents: Math.round(group.cost / group.quantity),
      }));
  }

  /** Unidades aceptadas por línea del pedido de venta (suben `quantity_returned`). */
  acceptedBySalesLine(): Map<string, number> {
    const accepted = new Map<string, number>();
    for (const item of this.props.items) {
      if (item.accepted === true) accepted.set(item.salesOrderLineId, item.quantity);
    }
    return accepted;
  }

  /** Documento de inventario que devolvió lo aceptado al stock. */
  attachDocument(documentId: string): void {
    this.props = { ...this.props, inventoryDocumentId: documentId };
  }
}

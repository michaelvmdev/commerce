import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { type StaffRef } from '../../inventory/domain/inventory-document';
import {
  DISCOUNT_SCALE,
  formatDecimal,
  microsToCents,
  ONE_PEN_RATE,
  parseDecimal,
  PRICE_SCALE,
  RATE_SCALE,
  unitCostMicrosPen,
} from './amounts';
import { type PurchaseOrder } from './purchase-order';

/**
 * Recepción de mercadería contra una orden de compra (doc 14 §5, doc 13 §15). Las cantidades van en
 * **unidades de compra**; lo aceptado entra al stock en unidades base (× factor) con un documento
 * `purchase_receipt` (SUNAT 02) al costo de la orden en soles. Lo rechazado se devuelve en la puerta
 * y sigue pendiente en la orden. Una recepción contabilizada no cambia.
 */

export const RECEIPT_STOCK_STATUSES = ['available', 'quarantine'] as const;
export type ReceiptStockStatus = (typeof RECEIPT_STOCK_STATUSES)[number];

export const RECEIPT_LIMITS = { lines: 200, notes: 500, rejectionReason: 250 } as const;

export interface ReceiptLineInput {
  readonly orderLineId: string;
  readonly quantityReceived: number;
  readonly quantityRejected: number;
  readonly rejectionReason: string | null;
  readonly toStatus: ReceiptStockStatus;
}

export interface ReceiptInput {
  readonly supplierGuideSeries: string | null;
  readonly supplierGuideNumber: string | null;
  readonly receivedAt: Date | null;
  readonly notes: string | null;
  readonly lines: readonly ReceiptLineInput[];
}

export interface GoodsReceiptLine {
  readonly id: string;
  readonly purchaseOrderLineId: string;
  readonly variantId: string;
  readonly quantityReceived: number;
  readonly quantityAccepted: number;
  readonly quantityRejected: number;
  readonly rejectionReason: string | null;
  readonly toStatus: ReceiptStockStatus;
  /** Costo por unidad de compra en soles, sin IGV, con 6 decimales. */
  readonly unitCost: string;
}

export interface GoodsReceiptProps {
  readonly id: string;
  readonly number: string;
  readonly purchaseOrderId: string;
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly supplierGuideSeries: string | null;
  readonly supplierGuideNumber: string | null;
  readonly receivedAt: Date;
  readonly receivedBy: StaffRef;
  readonly inventoryDocumentId: string | null;
  readonly notes: string | null;
  readonly lines: readonly GoodsReceiptLine[];
  readonly createdAt: Date;
}

/** Línea del documento de inventario: unidades base y costo por unidad base en céntimos. */
export interface StockEntry {
  readonly variantId: string;
  readonly quantity: number;
  readonly toStatus: ReceiptStockStatus;
  readonly unitCostCents: number;
}

export interface PlannedReceipt {
  readonly receipt: GoodsReceiptProps;
  readonly stock: readonly StockEntry[];
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

/**
 * Arma la recepción y suma lo aceptado a la orden (`registerReceipt`). Si algo no cuadra, la orden
 * no cambia.
 */
export function receiveGoods(
  order: PurchaseOrder,
  input: ReceiptInput,
  ids: { readonly receipt: string; readonly number: string; readonly lines: readonly string[] },
  by: StaffRef,
  now: Date,
): Result<PlannedReceipt, DomainError> {
  if (input.lines.length === 0 || input.lines.length > RECEIPT_LIMITS.lines) {
    return invalid('purchasing.invalid_receipt_lines', `Indica entre 1 y ${RECEIPT_LIMITS.lines} líneas`);
  }
  const receivedAt = input.receivedAt ?? now;
  if (receivedAt > now) {
    return invalid('purchasing.future_date', 'La fecha de llegada no puede ser futura');
  }
  const series = input.supplierGuideSeries?.trim().toUpperCase() ?? '';
  const guideNumber = input.supplierGuideNumber?.trim() ?? '';
  if (series.length > 0 !== guideNumber.length > 0) {
    return invalid('purchasing.invalid_guide', 'Indica la serie y el número de la guía de remisión');
  }
  if (series.length > 0 && (!/^[A-Z0-9]{4}$/.test(series) || !/^\d{1,8}$/.test(guideNumber))) {
    return invalid(
      'purchasing.invalid_guide',
      'La guía de remisión va como serie de 4 caracteres y número de hasta 8 dígitos',
    );
  }
  const notes = input.notes?.trim() ?? '';
  if (notes.length > RECEIPT_LIMITS.notes) {
    return invalid('purchasing.invalid_text', `Las notas admiten hasta ${RECEIPT_LIMITS.notes} caracteres`);
  }
  const props = order.snapshot();
  const rate =
    props.currency === 'PEN' || props.exchangeRate === null
      ? ONE_PEN_RATE
      : (parseDecimal(props.exchangeRate, RATE_SCALE, 3) ?? ONE_PEN_RATE);
  const lines: GoodsReceiptLine[] = [];
  const stock: StockEntry[] = [];
  const accepted = new Map<string, number>();
  for (const [index, entry] of input.lines.entries()) {
    const at = { line: index + 1 };
    const id = ids.lines[index];
    if (id === undefined) throw new Error('Falta el id de una línea');
    const orderLine = order.line(entry.orderLineId);
    if (orderLine === null) {
      return invalid('purchasing.unknown_order_line', 'Esa línea no es de la orden', at);
    }
    if (accepted.has(orderLine.id)) {
      return invalid('purchasing.duplicate_line', 'Cada línea de la orden va una sola vez', at);
    }
    const { quantityReceived: received, quantityRejected: rejected } = entry;
    if (
      !Number.isInteger(received) ||
      !Number.isInteger(rejected) ||
      received <= 0 ||
      rejected < 0 ||
      rejected > received
    ) {
      return invalid(
        'purchasing.invalid_quantity',
        'Lo recibido es un entero positivo y lo rechazado no lo supera',
        at,
      );
    }
    const reason = entry.rejectionReason?.trim() ?? '';
    if (rejected > 0 && (reason.length < 3 || reason.length > RECEIPT_LIMITS.rejectionReason)) {
      return invalid(
        'purchasing.rejection_reason_required',
        'Indica por qué se rechaza (3 a 250 caracteres)',
        at,
      );
    }
    const quantityAccepted = received - rejected;
    accepted.set(orderLine.id, quantityAccepted);
    const pricing = {
      unitPriceMicros: parseDecimal(orderLine.unitPrice, PRICE_SCALE, 12) ?? 0n,
      discountHundredths:
        orderLine.discountPercent === null
          ? 0n
          : (parseDecimal(orderLine.discountPercent, DISCOUNT_SCALE, 3) ?? 0n),
    };
    lines.push({
      id,
      purchaseOrderLineId: orderLine.id,
      variantId: orderLine.variantId,
      quantityReceived: received,
      quantityAccepted,
      quantityRejected: rejected,
      rejectionReason: rejected > 0 ? reason : null,
      toStatus: entry.toStatus,
      unitCost: formatDecimal(unitCostMicrosPen(pricing, 1, rate), PRICE_SCALE),
    });
    if (quantityAccepted > 0) {
      stock.push({
        variantId: orderLine.variantId,
        quantity: quantityAccepted * orderLine.uomFactor,
        toStatus: entry.toStatus,
        unitCostCents: microsToCents(unitCostMicrosPen(pricing, orderLine.uomFactor, rate)),
      });
    }
  }
  const registered = order.registerReceipt(accepted);
  if (!registered.ok) return registered;
  return ok({
    receipt: {
      id: ids.receipt,
      number: ids.number,
      purchaseOrderId: props.id,
      supplierId: props.supplierId,
      warehouseId: props.warehouseId,
      supplierGuideSeries: series.length > 0 ? series : null,
      supplierGuideNumber: guideNumber.length > 0 ? guideNumber : null,
      receivedAt,
      receivedBy: by,
      inventoryDocumentId: null,
      notes: notes.length > 0 ? notes : null,
      lines,
      createdAt: now,
    },
    stock,
  });
}

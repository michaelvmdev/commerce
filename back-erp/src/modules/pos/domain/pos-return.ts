import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { type PaymentMedium } from './pos-sale';

/**
 * Anulación y devolución en caja (doc 19 §4). La **anulación** devuelve toda la venta en su mismo
 * turno (nota de crédito total); la **devolución** es parcial y posterior (nota motivo 07). El monto
 * de cada línea es proporcional a lo cobrado y la última devolución de una línea se lleva lo que
 * falta, así lo devuelto nunca pasa de lo cobrado.
 */
export type ReturnKind = 'void' | 'return';
export type ReturnStockStatus = 'available' | 'damaged';

export const RETURN_STOCK_STATUSES: readonly ReturnStockStatus[] = ['available', 'damaged'];

export interface SoldLine {
  readonly salesOrderLineId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly quantity: number;
  readonly quantityReturned: number;
  readonly totalCents: number;
  readonly taxCents: number;
  /** Lo ya devuelto en caja de esta línea. */
  readonly returnedAmountCents: number;
  readonly returnedTaxCents: number;
  /** Costo con que salió (para reingresar al mismo costo). */
  readonly unitCostCents: number | null;
}

export interface ReturnLineInput {
  readonly salesOrderLineId: string;
  readonly quantity: number;
  readonly toStatus: ReturnStockStatus;
}

export interface PlannedReturnLine {
  readonly salesOrderLineId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly quantity: number;
  readonly amountCents: number;
  readonly taxCents: number;
  readonly toStatus: ReturnStockStatus;
  readonly unitCostCents: number;
}

const invalid = (code: string, message: string, details: Record<string, unknown> = {}) =>
  err(DomainError.validation(code, message, details));

/** Parte proporcional de un monto; la que completa la línea se lleva el resto. */
function share(total: number, already: number, quantity: number, returnedBefore: number, take: number) {
  if (returnedBefore + take === quantity) return total - already;
  return Math.floor((total * take) / quantity);
}

export function planReturn(input: {
  readonly kind: ReturnKind;
  readonly lines: readonly SoldLine[];
  readonly requested: readonly ReturnLineInput[];
}): Result<{ lines: PlannedReturnLine[]; amountCents: number }, DomainError> {
  const byId = new Map(input.lines.map((line) => [line.salesOrderLineId, line]));
  const requested =
    input.kind === 'void'
      ? input.lines.map((line) => ({
          salesOrderLineId: line.salesOrderLineId,
          quantity: line.quantity,
          toStatus:
            input.requested.find((r) => r.salesOrderLineId === line.salesOrderLineId)?.toStatus ??
            'available',
        }))
      : input.requested;
  if (input.kind === 'void' && input.lines.some((line) => line.quantityReturned > 0)) {
    return err(
      DomainError.businessRule(
        'pos.sale_has_returns',
        'La venta ya tiene devoluciones: devuelve lo que queda',
      ),
    );
  }
  if (requested.length === 0) return invalid('pos.invalid_return', 'Indica qué se devuelve');
  const seen = new Set<string>();
  const lines: PlannedReturnLine[] = [];
  for (const [index, item] of requested.entries()) {
    const sold = byId.get(item.salesOrderLineId);
    if (sold === undefined) {
      return invalid('pos.invalid_return', 'La línea no es de esta venta', { index });
    }
    if (seen.has(item.salesOrderLineId)) {
      return invalid('pos.invalid_return', 'La línea está dos veces', { index });
    }
    seen.add(item.salesOrderLineId);
    if (!RETURN_STOCK_STATUSES.includes(item.toStatus)) {
      return invalid('pos.invalid_return', 'El estado es available o damaged', { index });
    }
    const returnable = sold.quantity - sold.quantityReturned;
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > returnable) {
      return err(
        DomainError.businessRule(
          'pos.quantity_exceeds_sold',
          `De ${sold.sku} quedan ${returnable} por devolver`,
          {
            index,
            returnable,
          },
        ),
      );
    }
    if (sold.unitCostCents === null) {
      return err(
        DomainError.businessRule('pos.cost_missing', `${sold.sku} no tiene costo de salida`, { index }),
      );
    }
    lines.push({
      salesOrderLineId: sold.salesOrderLineId,
      variantId: sold.variantId,
      sku: sold.sku,
      quantity: item.quantity,
      amountCents: share(
        sold.totalCents,
        sold.returnedAmountCents,
        sold.quantity,
        sold.quantityReturned,
        item.quantity,
      ),
      taxCents: share(
        sold.taxCents,
        sold.returnedTaxCents,
        sold.quantity,
        sold.quantityReturned,
        item.quantity,
      ),
      toStatus: item.toStatus,
      unitCostCents: sold.unitCostCents,
    });
  }
  const amountCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  if (amountCents <= 0) return invalid('pos.invalid_return', 'La devolución no tiene monto');
  return ok({ lines, amountCents });
}

// ─── Reembolso ──────────────────────────────────────────────────────────────

export interface PaidPayment {
  readonly id: string;
  readonly medium: PaymentMedium;
  readonly provider: string | null;
  readonly operationNumber: string | null;
  readonly amountCents: number;
  /** Lo ya devuelto por este pago. */
  readonly refundedCents: number;
}

export interface RefundInput {
  readonly medium: PaymentMedium;
  /** Pago de la venta que se revierte (tarjeta o billetera). */
  readonly paymentId: string | null;
  readonly amountCents: number;
}

export interface PlannedRefund {
  readonly lineNumber: number;
  readonly medium: PaymentMedium;
  readonly payment: PaidPayment | null;
  readonly amountCents: number;
}

/**
 * Cómo se devuelve el dinero: en efectivo de la caja (no más que lo que hay) o por el mismo pago con
 * tarjeta o billetera (no más que lo cobrado por él). Sin indicar: cada pago, en orden, hasta cubrir
 * el monto (la anulación devuelve cada pago completo).
 */
export function planRefunds(input: {
  readonly amountCents: number;
  readonly refunds: readonly RefundInput[] | null;
  readonly payments: readonly PaidPayment[];
  readonly cashAvailableCents: number;
}): Result<PlannedRefund[], DomainError> {
  const free = new Map(input.payments.map((p) => [p.id, p.amountCents - p.refundedCents]));
  const planned: PlannedRefund[] = [];
  if (input.refunds === null) {
    let missing = input.amountCents;
    for (const payment of input.payments) {
      const take = Math.min(missing, free.get(payment.id) ?? 0);
      if (take <= 0) continue;
      planned.push({
        lineNumber: planned.length + 1,
        medium: payment.medium,
        payment: payment.medium === 'cash' ? null : payment,
        amountCents: take,
      });
      missing -= take;
    }
    if (missing > 0) {
      return invalid('pos.refunds_mismatch', 'Los pagos no alcanzan para devolver el monto', {
        missingCents: missing,
      });
    }
  } else {
    if (input.refunds.length === 0 || input.refunds.length > 5) {
      return invalid('pos.invalid_refund', 'Indica de 1 a 5 reembolsos');
    }
    for (const [index, refund] of input.refunds.entries()) {
      if (!Number.isSafeInteger(refund.amountCents) || refund.amountCents <= 0) {
        return invalid('pos.invalid_refund', 'El monto es un entero de céntimos mayor que 0', { index });
      }
      if (refund.medium === 'cash') {
        if (refund.paymentId !== null) {
          return invalid('pos.invalid_refund', 'El efectivo no revierte un pago', { index });
        }
        planned.push({
          lineNumber: index + 1,
          medium: 'cash',
          payment: null,
          amountCents: refund.amountCents,
        });
        continue;
      }
      const payment = input.payments.find((p) => p.id === refund.paymentId);
      if (payment === undefined || payment.medium !== refund.medium) {
        return invalid('pos.invalid_refund', 'Indica el pago con tarjeta o billetera que se revierte', {
          index,
        });
      }
      const left = free.get(payment.id) ?? 0;
      if (refund.amountCents > left) {
        return err(
          DomainError.businessRule(
            'pos.refund_exceeds_payment',
            'Se devuelve más de lo cobrado con ese pago',
            {
              index,
              availableCents: left,
            },
          ),
        );
      }
      free.set(payment.id, left - refund.amountCents);
      planned.push({
        lineNumber: index + 1,
        medium: refund.medium,
        payment,
        amountCents: refund.amountCents,
      });
    }
    const sum = planned.reduce((acc, refund) => acc + refund.amountCents, 0);
    if (sum !== input.amountCents) {
      return invalid('pos.refunds_mismatch', 'Los reembolsos no suman lo devuelto', {
        amountCents: input.amountCents,
        refundedCents: sum,
      });
    }
  }
  const cash = planned.filter((r) => r.medium === 'cash').reduce((acc, r) => acc + r.amountCents, 0);
  if (cash > input.cashAvailableCents) {
    return err(
      DomainError.businessRule('pos.insufficient_cash', 'La caja no tiene ese efectivo para devolver', {
        availableCents: input.cashAvailableCents,
      }),
    );
  }
  return ok(planned);
}

export function returnNumber(sequence: number | bigint): string {
  return `DPOS-${String(sequence).padStart(6, '0')}`;
}

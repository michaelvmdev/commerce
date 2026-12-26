import { DomainError, err, ok, type Result } from '@commerce/kernel';
import {
  type InventoryDocumentProps,
  type MovementDirection,
  type StockStatus,
  sunatOperationType,
} from './inventory-document';
import { averageUnitCostCents, issue, receive, type Valuation } from './valuation';

/** Saldo detallado (doc 13 §2): SKU × ubicación × estado. Los lotes llegan con `trackingType`. */
export interface BalanceKey {
  readonly variantId: string;
  readonly locationId: string;
  readonly status: StockStatus;
}

export const balanceKey = (key: BalanceKey): string => `${key.variantId}|${key.locationId}|${key.status}`;

/** Lo que el libro de stock leyó **con bloqueo** antes de contabilizar. */
export interface PostingSnapshot {
  valuation(variantId: string): Valuation;
  balance(key: BalanceKey): number;
}

export interface PlannedMovement {
  readonly lineId: string;
  readonly variantId: string;
  readonly locationId: string;
  readonly direction: MovementDirection;
  readonly quantity: number;
  readonly fromStatus: StockStatus | null;
  readonly toStatus: StockStatus | null;
  /** Costo unitario en céntimos (con decimales: promedio). */
  readonly unitCostCents: number;
  readonly totalCostCents: number;
  /** Kardex valorizado: saldo y costo promedio de la empresa DESPUÉS del movimiento. */
  readonly balanceQuantityAfter: number;
  readonly averageCostAfterCents: number;
  readonly sunatOperationType: string | null;
}

export interface PostingPlan {
  readonly movements: readonly PlannedMovement[];
  /** Saldo final de cada combinación tocada. */
  readonly balances: ReadonlyMap<string, BalanceKey & { readonly quantity: number }>;
  /** Valorización final de cada SKU tocado. */
  readonly valuations: ReadonlyMap<string, Valuation>;
}

/**
 * Motor de contabilización (puro): recorre las líneas en orden, valida que haya stock en el estado
 * y la ubicación de origen (doc 13 §1.5, stock negativo prohibido), valoriza al promedio ponderado
 * y devuelve los movimientos del ledger con el kardex. Varias líneas del mismo SKU se encadenan.
 */
export function planPosting(
  document: InventoryDocumentProps,
  snapshot: PostingSnapshot,
): Result<PostingPlan, DomainError> {
  const valuations = new Map<string, Valuation>();
  const balances = new Map<string, BalanceKey & { quantity: number }>();
  const valuationOf = (variantId: string): Valuation =>
    valuations.get(variantId) ?? snapshot.valuation(variantId);
  const balanceOf = (key: BalanceKey): number =>
    balances.get(balanceKey(key))?.quantity ?? snapshot.balance(key);
  const setBalance = (key: BalanceKey, quantity: number) =>
    balances.set(balanceKey(key), {
      variantId: key.variantId,
      locationId: key.locationId,
      status: key.status,
      quantity,
    });

  const sunat = sunatOperationType(document.type);
  const movements: PlannedMovement[] = [];
  for (const [index, line] of document.lines.entries()) {
    const before = valuationOf(line.variantId);
    let after = before;
    let totalCostCents: number;
    let unitCostCents: number;

    if (line.valueCents !== null) {
      // Revaloración de costo (solo valor): sube el valor de las unidades de la importación que
      // siguen en stock en la empresa; lo que ya se vendió va al costo de ventas (lo hace el asiento).
      const units = Math.min(before.quantity, line.quantity);
      totalCostCents = Math.round((line.valueCents * units) / line.quantity);
      unitCostCents = units === 0 ? 0 : totalCostCents / units;
      after = { quantity: before.quantity, valueCents: before.valueCents + totalCostCents };
      valuations.set(line.variantId, after);
      movements.push({
        lineId: line.id,
        variantId: line.variantId,
        locationId: line.locationId,
        direction: 'none',
        quantity: 0,
        fromStatus: null,
        toStatus: null,
        unitCostCents,
        totalCostCents,
        balanceQuantityAfter: after.quantity,
        averageCostAfterCents: averageUnitCostCents(after) ?? 0,
        sunatOperationType: null,
      });
      continue;
    }
    if (line.direction === 'in') {
      const average = averageUnitCostCents(before);
      const cost = line.unitCostCents ?? (average === null ? null : average);
      if (cost === null) {
        return err(
          DomainError.validation(
            'inventory.cost_required',
            'Ese SKU no tiene costo promedio: indica el costo unitario de la entrada',
            { line: index + 1, variantId: line.variantId },
          ),
        );
      }
      totalCostCents = Math.round(cost * line.quantity);
      unitCostCents = totalCostCents / line.quantity;
      after = receive(before, line.quantity, totalCostCents);
      const to = {
        variantId: line.variantId,
        locationId: line.locationId,
        status: line.toStatus ?? 'available',
      };
      setBalance(to, balanceOf(to) + line.quantity);
    } else {
      const from = {
        variantId: line.variantId,
        locationId: line.locationId,
        status: line.fromStatus ?? 'available',
      };
      const available = balanceOf(from);
      if (available < line.quantity) {
        return err(
          DomainError.businessRule(
            'inventory.insufficient_stock',
            'No hay stock suficiente para ese movimiento',
            {
              line: index + 1,
              variantId: line.variantId,
              locationId: line.locationId,
              status: from.status,
              requested: line.quantity,
              available,
            },
          ),
        );
      }
      setBalance(from, available - line.quantity);
      if (line.direction === 'out') {
        const issued = issue(before, line.quantity);
        if (!issued.ok) return issued;
        after = issued.value.valuation;
        totalCostCents = issued.value.costCents;
        unitCostCents = totalCostCents / line.quantity;
      } else {
        // Cambio de estado: la cantidad física y el valor de la empresa no cambian.
        const to = {
          variantId: line.variantId,
          locationId: line.locationId,
          status: line.toStatus ?? 'available',
        };
        setBalance(to, balanceOf(to) + line.quantity);
        unitCostCents = averageUnitCostCents(before) ?? 0;
        totalCostCents = Math.round(unitCostCents * line.quantity);
      }
    }
    valuations.set(line.variantId, after);
    movements.push({
      lineId: line.id,
      variantId: line.variantId,
      locationId: line.locationId,
      direction: line.direction,
      quantity: line.quantity,
      fromStatus: line.fromStatus,
      toStatus: line.toStatus,
      unitCostCents,
      totalCostCents,
      balanceQuantityAfter: after.quantity,
      averageCostAfterCents: averageUnitCostCents(after) ?? 0,
      sunatOperationType: line.direction === 'none' ? null : sunat,
    });
  }
  return ok({ movements, balances, valuations });
}

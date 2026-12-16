import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Valorización por **promedio ponderado móvil a nivel empresa** (doc 13 §10.2, decisión §18.1).
 * Se guarda la cantidad y el **valor total en céntimos** (sin IGV); el costo promedio se deriva.
 * Así las salidas nunca arrastran redondeos: la última unidad se lleva exactamente lo que queda.
 */
export interface Valuation {
  readonly quantity: number;
  readonly valueCents: number;
}

export const EMPTY_VALUATION: Valuation = { quantity: 0, valueCents: 0 };

/** Costo promedio por unidad en céntimos (con decimales); null sin stock. */
export function averageUnitCostCents(valuation: Valuation): number | null {
  return valuation.quantity === 0 ? null : valuation.valueCents / valuation.quantity;
}

/** Entrada valorizada: suma cantidad y valor (el promedio se recalcula solo). */
export function receive(valuation: Valuation, quantity: number, totalCostCents: number): Valuation {
  return {
    quantity: valuation.quantity + quantity,
    valueCents: valuation.valueCents + totalCostCents,
  };
}

/**
 * Salida al costo promedio vigente. Devuelve el costo de lo que sale (céntimos enteros) y la
 * valorización restante; si sale todo, sale todo el valor.
 */
export function issue(
  valuation: Valuation,
  quantity: number,
): Result<{ readonly valuation: Valuation; readonly costCents: number }, DomainError> {
  if (quantity > valuation.quantity) {
    return err(
      DomainError.businessRule('inventory.valuation_underflow', 'No hay unidades valorizadas suficientes', {
        requested: quantity,
        valued: valuation.quantity,
      }),
    );
  }
  const costCents =
    quantity === valuation.quantity
      ? valuation.valueCents
      : Math.round((valuation.valueCents * quantity) / valuation.quantity);
  return ok({
    valuation: { quantity: valuation.quantity - quantity, valueCents: valuation.valueCents - costCents },
    costCents,
  });
}

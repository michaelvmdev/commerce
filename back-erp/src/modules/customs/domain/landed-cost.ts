import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { parseDecimal, toPenCents } from '../../purchasing/domain/amounts';

/**
 * Gastos de la importación y su reparto en el costo de los productos (doc 20 §5): cada gasto se
 * reparte entre los SKUs recibidos según su base (valor, peso o unidades) por resto mayor, así la
 * suma cuadra al céntimo. Lo que no se revaloriza (unidades ya vendidas) es costo de ventas.
 */
export const COST_CONCEPTS = [
  'freight',
  'insurance',
  'customs_duties',
  'customs_agent',
  'storage',
  'local_transport',
  'other',
] as const;
export type CostConcept = (typeof COST_CONCEPTS)[number];

export const ALLOCATION_BASES = ['value', 'weight', 'quantity'] as const;
export type AllocationBasis = (typeof ALLOCATION_BASES)[number];

export const isCostConcept = (value: string): value is CostConcept =>
  (COST_CONCEPTS as readonly string[]).includes(value);
export const isAllocationBasis = (value: string): value is AllocationBasis =>
  (ALLOCATION_BASES as readonly string[]).includes(value);

export interface ImportCostProps {
  readonly id: string;
  readonly importFileId: string;
  readonly concept: CostConcept;
  readonly description: string;
  readonly supplierInvoiceId: string | null;
  readonly customsDeclarationId: string | null;
  readonly currency: 'PEN' | 'USD';
  /** Sin IGV, en la moneda del documento. */
  readonly amountCents: number;
  readonly exchangeRate: string | null;
  readonly amountPenCents: number;
  readonly basis: AllocationBasis;
  readonly liquidationId: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
}

/** Factura de proveedor de la que se toma un gasto. */
export interface CostInvoiceRef {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly approval: string | null;
  readonly currency: 'PEN' | 'USD';
  readonly exchangeRate: string | null;
  /** Base imponible + no gravado (lo que puede ser costo), en la moneda de la factura. */
  readonly costBaseCents: number;
  /** Ya tomado de esta factura en otros gastos (de expedientes no anulados). */
  readonly usedCents: number;
}

export const COST_LIMITS = { description: 200 } as const;

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

/** Gasto tomado de una factura de proveedor registrada (flete, seguro, agente, almacén…). */
export function costFromInvoice(input: {
  readonly id: string;
  readonly importFileId: string;
  readonly concept: string;
  readonly description: string;
  readonly basis: string;
  /** Sin monto: todo lo que queda de la factura. */
  readonly amountCents: number | null;
  readonly invoice: CostInvoiceRef;
  readonly createdBy: string;
  readonly now: Date;
}): Result<ImportCostProps, DomainError> {
  if (!isCostConcept(input.concept) || input.concept === 'customs_duties') {
    return invalid('customs.invalid_concept', 'El concepto no es válido (los derechos salen de la DAM)');
  }
  if (!isAllocationBasis(input.basis)) {
    return invalid('customs.invalid_basis', 'La base de reparto es value, weight o quantity');
  }
  const description = input.description.trim();
  if (description.length < 3 || description.length > COST_LIMITS.description) {
    return invalid('customs.invalid_description', 'La descripción va de 3 a 200 caracteres');
  }
  const invoice = input.invoice;
  if (invoice.status === 'cancelled' || invoice.status === 'draft') {
    return err(
      DomainError.businessRule('customs.invoice_not_valid', `La factura ${invoice.number} no está vigente`),
    );
  }
  if (invoice.approval === 'rejected') {
    return err(
      DomainError.businessRule('customs.invoice_not_valid', `La factura ${invoice.number} fue rechazada`),
    );
  }
  const remaining = invoice.costBaseCents - invoice.usedCents;
  const amount = input.amountCents ?? remaining;
  if (!Number.isInteger(amount) || amount <= 0 || amount > remaining) {
    return err(
      DomainError.businessRule(
        'customs.amount_exceeds_invoice',
        'El gasto no puede superar lo que queda de la base de la factura',
        { remainingCents: Math.max(0, remaining) },
      ),
    );
  }
  let amountPenCents = amount;
  if (invoice.currency === 'USD') {
    const rate = invoice.exchangeRate === null ? null : parseDecimal(invoice.exchangeRate, 6, 3);
    if (rate === null || rate <= 0n) {
      return err(
        DomainError.businessRule(
          'customs.exchange_rate_missing',
          'La factura en dólares no tiene tipo de cambio',
        ),
      );
    }
    amountPenCents = toPenCents(amount, rate);
  }
  return ok({
    id: input.id,
    importFileId: input.importFileId,
    concept: input.concept,
    description,
    supplierInvoiceId: invoice.id,
    customsDeclarationId: null,
    currency: invoice.currency,
    amountCents: amount,
    exchangeRate: invoice.currency === 'USD' ? invoice.exchangeRate : null,
    amountPenCents,
    basis: input.basis,
    liquidationId: null,
    createdBy: input.createdBy,
    createdAt: input.now,
  });
}

/** Unidades recibidas de un SKU en el expediente, con su base de reparto. */
export interface ReceivedLine {
  readonly variantId: string;
  readonly sku: string;
  /** Unidades base aceptadas en las recepciones de las OC del expediente. */
  readonly quantity: number;
  /** Valor de lo recibido en soles sin IGV (al costo de la OC), en céntimos. */
  readonly valueCents: number;
  /** Peso unitario en gramos; null si el SKU no lo tiene. */
  readonly unitWeightGrams: number | null;
}

export interface AllocatedLine {
  readonly variantId: string;
  readonly quantity: number;
  readonly valueCents: number;
  readonly weightGrams: number | null;
  readonly allocatedCents: number;
  readonly allocations: readonly { readonly costId: string; readonly cents: number }[];
}

/** Reparte `amount` según los pesos por resto mayor (los empates, al primero). */
export function largestRemainder(amount: number, weights: readonly bigint[]): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0n);
  if (total === 0n) return weights.map(() => 0);
  const target = BigInt(amount);
  const floors = weights.map((weight) => (target * weight) / total);
  const remainders = weights.map((weight, index) => ({
    index,
    rest: target * weight - (floors[index] as bigint) * total,
  }));
  let left = target - floors.reduce((sum, value) => sum + value, 0n);
  remainders.sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1));
  const result = floors.map((value) => Number(value));
  for (const { index } of remainders) {
    if (left <= 0n) break;
    result[index] = (result[index] as number) + 1;
    left -= 1n;
  }
  return result;
}

const basisWeight = (line: ReceivedLine, basis: AllocationBasis): bigint => {
  switch (basis) {
    case 'value':
      return BigInt(line.valueCents);
    case 'quantity':
      return BigInt(line.quantity);
    case 'weight':
      return BigInt(line.unitWeightGrams ?? 0) * BigInt(line.quantity);
  }
};

/** Reparte cada gasto sin liquidar entre los SKUs recibidos. */
export function allocateCosts(
  lines: readonly ReceivedLine[],
  costs: readonly Pick<ImportCostProps, 'id' | 'amountPenCents' | 'basis'>[],
): Result<AllocatedLine[], DomainError> {
  if (lines.length === 0) {
    return err(DomainError.businessRule('customs.nothing_received', 'El expediente no tiene nada recibido'));
  }
  if (costs.length === 0) {
    return err(DomainError.businessRule('customs.nothing_to_liquidate', 'No hay gastos sin liquidar'));
  }
  if (costs.some((cost) => cost.basis === 'weight')) {
    const missing = lines.filter((line) => line.unitWeightGrams === null || line.unitWeightGrams <= 0);
    if (missing.length > 0) {
      return err(
        DomainError.businessRule(
          'customs.weight_missing',
          'Para repartir por peso, todos los SKUs deben tener peso',
          {
            skus: missing.map((line) => line.sku),
          },
        ),
      );
    }
  }
  const allocations = lines.map(() => [] as { costId: string; cents: number }[]);
  for (const cost of costs) {
    const weights = lines.map((line) => basisWeight(line, cost.basis));
    if (weights.every((weight) => weight === 0n)) {
      return err(
        DomainError.businessRule('customs.zero_basis', 'Lo recibido no tiene base para repartir este gasto', {
          costId: cost.id,
          basis: cost.basis,
        }),
      );
    }
    largestRemainder(cost.amountPenCents, weights).forEach((cents, index) => {
      if (cents > 0) allocations[index]?.push({ costId: cost.id, cents });
    });
  }
  return ok(
    lines.map((line, index) => {
      const own = allocations[index] ?? [];
      return {
        variantId: line.variantId,
        quantity: line.quantity,
        valueCents: line.valueCents,
        weightGrams: line.unitWeightGrams === null ? null : line.unitWeightGrams * line.quantity,
        allocatedCents: own.reduce((sum, item) => sum + item.cents, 0),
        allocations: own,
      };
    }),
  );
}

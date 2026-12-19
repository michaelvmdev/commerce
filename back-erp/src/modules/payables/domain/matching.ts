import { parseDecimal, roundDiv } from '../../purchasing/domain/amounts';
import { type UblInvoiceLine } from './ubl-invoice';

/**
 * Match de 3 vías por línea (doc 14 §6.3, decisión §17.4): OC ↔ recepción ↔ factura. Cantidad
 * exacta (lo facturado no supera lo recibido y aún no facturado) y precio dentro de la tolerancia
 * (por defecto ±1 % o S/ 1 por línea, política `invoice_match_tolerance`).
 */
export const MATCH_RESULTS = [
  'match',
  'price_diff',
  'qty_diff',
  'no_po',
  'no_po_line',
  'currency_diff',
] as const;
export type MatchResult = (typeof MATCH_RESULTS)[number];

export interface MatchTolerance {
  /** Porcentaje en centésimas (1 % = 100). */
  readonly percentHundredths: number;
  readonly amountCents: number;
}

export const DEFAULT_TOLERANCE: MatchTolerance = { percentHundredths: 100, amountCents: 100 };

/** Lee la política (`{"percent": 1, "amountCents": 100}`); si falta o no es válida, la de la decisión §17.4. */
export function toleranceFrom(value: unknown): MatchTolerance {
  if (typeof value !== 'object' || value === null) return DEFAULT_TOLERANCE;
  const { percent, amountCents } = value as { percent?: unknown; amountCents?: unknown };
  const parsedPercent = parseDecimal(String(percent), 2, 3);
  if (parsedPercent === null || !Number.isInteger(amountCents) || (amountCents as number) < 0) {
    return DEFAULT_TOLERANCE;
  }
  return { percentHundredths: Number(parsedPercent), amountCents: amountCents as number };
}

/** Línea de la OC tal como está al registrar la factura. */
export interface OrderLineForMatch {
  readonly id: string;
  readonly variantId: string;
  readonly sku: string;
  readonly barcode: string | null;
  readonly quantity: number;
  /** Aceptado en las recepciones (unidades de compra). */
  readonly quantityReceived: number;
  readonly quantityInvoiced: number;
  /** Precio por unidad de compra sin IGV (texto con 6 decimales) y descuento %. */
  readonly unitPrice: string;
  readonly discountPercent: string | null;
}

export interface LineMatch {
  readonly result: MatchResult;
  readonly purchaseOrderLineId: string | null;
  readonly variantId: string | null;
  readonly priceDifferenceCents: number | null;
  /** Diezmilésimas facturadas de más sobre lo disponible. */
  readonly quantityDifference: number | null;
}

const TEN_THOUSAND = 10_000;

/** Valor esperado de la línea con el precio neto de la OC, en céntimos. */
export function expectedLineCents(line: OrderLineForMatch, quantityTenThousandths: number): number {
  const price = parseDecimal(line.unitPrice, 6) ?? 0n;
  const discount = line.discountPercent === null ? 0n : (parseDecimal(line.discountPercent, 2) ?? 0n);
  // soles = micros/10^6 × diezmilésimas/10^4 × (10000 − descuento)/10^4 → céntimos = ÷ 10^12
  const numerator = price * BigInt(quantityTenThousandths) * (10_000n - discount);
  return Number(roundDiv(numerator, 1_000_000_000_000n));
}

/** Pendiente de facturar de la línea, en diezmilésimas. */
export function availableToInvoice(line: OrderLineForMatch): number {
  return Math.round((line.quantityReceived - line.quantityInvoiced) * TEN_THOUSAND);
}

function withinTolerance(differenceCents: number, expectedCents: number, tolerance: MatchTolerance): boolean {
  const byPercent = Math.round((Math.abs(expectedCents) * tolerance.percentHundredths) / TEN_THOUSAND);
  return Math.abs(differenceCents) <= Math.max(byPercent, tolerance.amountCents);
}

/**
 * Relaciona cada línea de la factura con una línea de la OC: la indicada por quien registra; si no,
 * por código (GTIN = código de barras, código del proveedor = SKU); si no, la única línea libre
 * cuyo precio cuadra. Cada línea de la OC se usa una sola vez.
 */
export function suggestMapping(
  invoiceLines: readonly UblInvoiceLine[],
  orderLines: readonly OrderLineForMatch[],
  explicit: ReadonlyMap<number, string>,
  tolerance: MatchTolerance,
): Map<number, string | null> {
  const used = new Set<string>();
  const mapping = new Map<number, string | null>();
  for (const line of invoiceLines) {
    const chosen = explicit.get(line.lineNumber);
    if (chosen !== undefined && orderLines.some((candidate) => candidate.id === chosen)) used.add(chosen);
  }
  for (const line of invoiceLines) {
    const chosen = explicit.get(line.lineNumber);
    if (chosen !== undefined) {
      mapping.set(line.lineNumber, orderLines.some((candidate) => candidate.id === chosen) ? chosen : null);
      continue;
    }
    const free = orderLines.filter((candidate) => !used.has(candidate.id));
    const byCode = free.find(
      (candidate) =>
        (line.gtin !== null && candidate.barcode === line.gtin) ||
        (line.sellersItemCode !== null && candidate.sku === line.sellersItemCode.toUpperCase()),
    );
    const byPrice = free.filter((candidate) =>
      withinTolerance(
        line.lineExtensionCents - expectedLineCents(candidate, line.quantityTenThousandths),
        expectedLineCents(candidate, line.quantityTenThousandths),
        tolerance,
      ),
    );
    const found = byCode ?? (byPrice.length === 1 ? byPrice[0] : undefined);
    mapping.set(line.lineNumber, found?.id ?? null);
    if (found !== undefined) used.add(found.id);
  }
  return mapping;
}

/** Resultado del match de una línea ya relacionada (o no) con la OC. */
export function matchLine(input: {
  readonly line: UblInvoiceLine;
  readonly orderLine: OrderLineForMatch | null;
  readonly hasOrder: boolean;
  readonly sameCurrency: boolean;
  readonly tolerance: MatchTolerance;
  /** Diezmilésimas ya tomadas por otras líneas de esta misma factura. */
  readonly alreadyClaimed: number;
}): LineMatch {
  const { line, orderLine } = input;
  if (!input.hasOrder)
    return {
      result: 'no_po',
      purchaseOrderLineId: null,
      variantId: null,
      priceDifferenceCents: null,
      quantityDifference: null,
    };
  if (orderLine === null) {
    return {
      result: 'no_po_line',
      purchaseOrderLineId: null,
      variantId: null,
      priceDifferenceCents: null,
      quantityDifference: null,
    };
  }
  const base = { purchaseOrderLineId: orderLine.id, variantId: orderLine.variantId };
  if (!input.sameCurrency)
    return { ...base, result: 'currency_diff', priceDifferenceCents: null, quantityDifference: null };
  const available = availableToInvoice(orderLine) - input.alreadyClaimed;
  if (line.quantityTenThousandths > available) {
    return {
      ...base,
      result: 'qty_diff',
      priceDifferenceCents: null,
      quantityDifference: line.quantityTenThousandths - Math.max(available, 0),
    };
  }
  const expected = expectedLineCents(orderLine, line.quantityTenThousandths);
  const difference = line.lineExtensionCents - expected;
  if (!withinTolerance(difference, expected, input.tolerance)) {
    return { ...base, result: 'price_diff', priceDifferenceCents: difference, quantityDifference: null };
  }
  return {
    ...base,
    result: 'match',
    priceDifferenceCents: difference === 0 ? null : difference,
    quantityDifference: null,
  };
}

/** Match de toda la factura, en orden de línea. */
export function matchInvoice(input: {
  readonly lines: readonly UblInvoiceLine[];
  readonly orderLines: readonly OrderLineForMatch[] | null;
  readonly sameCurrency: boolean;
  readonly explicit: ReadonlyMap<number, string>;
  readonly tolerance: MatchTolerance;
}): Map<number, LineMatch> {
  const orderLines = input.orderLines ?? [];
  const mapping = suggestMapping(input.lines, orderLines, input.explicit, input.tolerance);
  const claimed = new Map<string, number>();
  const result = new Map<number, LineMatch>();
  for (const line of input.lines) {
    const id = mapping.get(line.lineNumber) ?? null;
    const orderLine = orderLines.find((candidate) => candidate.id === id) ?? null;
    const match = matchLine({
      line,
      orderLine,
      hasOrder: input.orderLines !== null,
      sameCurrency: input.sameCurrency,
      tolerance: input.tolerance,
      alreadyClaimed: orderLine === null ? 0 : (claimed.get(orderLine.id) ?? 0),
    });
    if (orderLine !== null)
      claimed.set(orderLine.id, (claimed.get(orderLine.id) ?? 0) + line.quantityTenThousandths);
    result.set(line.lineNumber, match);
  }
  return result;
}

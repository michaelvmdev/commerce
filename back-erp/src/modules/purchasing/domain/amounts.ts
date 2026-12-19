/**
 * Importes de compras (doc 14 §4.1): el precio unitario va **sin IGV** con hasta 6 decimales (compras
 * al por mayor) y el descuento con hasta 2; todo se calcula en enteros (`bigint`) para no perder
 * céntimos con flotantes. Los totales se guardan en céntimos.
 */

export const PRICE_SCALE = 6;
export const RATE_SCALE = 6;
export const DISCOUNT_SCALE = 2;

const ONE_MICRO = 1_000_000n;
/** 100 % en centésimas de punto (2 decimales). */
const FULL_DISCOUNT = 10_000n;

/** Lee un decimal no negativo con hasta `scale` decimales como entero escalado; null si no es válido. */
export function parseDecimal(text: string, scale: number, maxIntegerDigits = 12): bigint | null {
  const match = new RegExp(`^(\\d{1,${maxIntegerDigits}})(?:\\.(\\d{1,${scale}}))?$`).exec(text.trim());
  if (match === null) return null;
  // `scale` ≥ 1: la fracción rellenada nunca queda vacía.
  return BigInt(String(match[1])) * 10n ** BigInt(scale) + BigInt((match[2] ?? '').padEnd(scale, '0'));
}

/** Entero escalado → texto con `scale` decimales (`1250000` con 6 → `1.250000`). */
export function formatDecimal(value: bigint, scale: number): string {
  const unit = 10n ** BigInt(scale);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const fraction = (abs % unit).toString().padStart(scale, '0');
  return scale === 0 ? `${sign}${abs / unit}` : `${sign}${abs / unit}.${fraction}`;
}

/** División entera redondeando la mitad hacia arriba (solo no negativos). */
export function roundDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export interface LinePricing {
  /** Unidades de compra. */
  readonly quantity: number;
  /** Precio por unidad de compra, sin IGV, en millonésimas. */
  readonly unitPriceMicros: bigint;
  /** Descuento en centésimas de punto (`1050` = 10,50 %). */
  readonly discountHundredths: bigint;
}

/** Valor de la línea sin IGV en céntimos: cantidad × precio × (1 − descuento). */
export function lineValueCents(line: LinePricing): number {
  const value = roundDiv(
    BigInt(line.quantity) * line.unitPriceMicros * (FULL_DISCOUNT - line.discountHundredths),
    FULL_DISCOUNT * 10_000n,
  );
  return Number(value);
}

/** IGV de un valor gravado con la tasa en puntos básicos (`1800` = 18 %). */
export function igvCents(valueCents: number, rateBasisPoints: number): number {
  return Number(roundDiv(BigInt(valueCents) * BigInt(rateBasisPoints), 10_000n));
}

/**
 * Costo de una unidad **base** en soles y millonésimas: precio neto de descuento ÷ factor de la
 * unidad de compra × tipo de cambio (1 en soles). Es lo que guarda la línea de la recepción.
 */
export function unitCostMicrosPen(
  line: Omit<LinePricing, 'quantity'>,
  uomFactor: number,
  exchangeRateMicros: bigint,
): bigint {
  return roundDiv(
    line.unitPriceMicros * (FULL_DISCOUNT - line.discountHundredths) * exchangeRateMicros,
    FULL_DISCOUNT * BigInt(uomFactor) * ONE_MICRO,
  );
}

/** Millonésimas → céntimos (el ledger valoriza en céntimos). */
export function microsToCents(micros: bigint): number {
  return Number(roundDiv(micros, 10_000n));
}

/** Monto en céntimos de otra moneda → soles con el tipo de cambio en millonésimas. */
export function toPenCents(cents: number, exchangeRateMicros: bigint): number {
  return Number(roundDiv(BigInt(cents) * exchangeRateMicros, ONE_MICRO));
}

export const ONE_PEN_RATE = ONE_MICRO;

import { Money, roundHalfUpDiv } from './money';

/**
 * IGV. La tasa llega en PUNTOS BÁSICOS desde la configuración con vigencia
 * (tax_parameters.igv_rate = 0.18 → 1 800). Nunca se fija en el código.
 */
export interface TaxBreakdown {
  /** Base imponible (valor de venta sin IGV). */
  readonly base: Money;
  readonly tax: Money;
  readonly total: Money;
}

/** Precio con IGV incluido → base + IGV (base = total / (1 + tasa), IGV = total − base). */
export function splitTaxIncluded(total: Money, rateBasisPoints: number): TaxBreakdown {
  assertRate(rateBasisPoints);
  const baseCents = roundHalfUpDiv(total.cents * 10_000, 10_000 + rateBasisPoints);
  const base = Money.cents(baseCents, total.currency);
  return { base, tax: total.subtract(base), total };
}

/** Base sin IGV → base + IGV + total. */
export function addTax(base: Money, rateBasisPoints: number): TaxBreakdown {
  assertRate(rateBasisPoints);
  const tax = base.percentage(rateBasisPoints);
  return { base, tax, total: base.add(tax) };
}

/** Convierte una tasa decimal en texto ("0.18") a puntos básicos (1 800) sin float. */
export function rateToBasisPoints(rate: string): number {
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(rate.trim());
  if (!match) throw new RangeError(`Tasa inválida: ${rate}`);
  const [, units, decimals = ''] = match;
  return Number(units) * 10_000 + Number(decimals.padEnd(4, '0'));
}

function assertRate(rateBasisPoints: number): void {
  if (!Number.isInteger(rateBasisPoints) || rateBasisPoints < 0 || rateBasisPoints > 10_000) {
    throw new RangeError('La tasa debe estar entre 0 y 10 000 puntos básicos');
  }
}

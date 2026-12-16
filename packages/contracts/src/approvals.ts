import { z } from 'zod';
import { centsSchema } from './envelope';

/**
 * Motor común de aprobaciones (doc 17 §3.7): lo que significa una política, compartido por el
 * ERP (que la guarda y decide) y el e-commerce (que proyecta las de sus documentos para saber
 * si una promoción necesita aprobación antes de activarse).
 */

/** Tipo de documento: `purchase_order`, `ecommerce_promotion`… Los del e-commerce llevan el prefijo. */
export const APPROVAL_DOCUMENT_TYPE_PATTERN = /^[a-z][a-z0-9_]{1,59}$/;
export const ECOMMERCE_DOCUMENT_TYPE_PREFIX = 'ecommerce_';

export const approvalDocumentTypeSchema = z.string().regex(APPROVAL_DOCUMENT_TYPE_PATTERN);

/** Condiciones de una política (todas deben cumplirse; sin condiciones, aplica siempre). */
export const approvalConditionsSchema = z
  .object({
    /** Monto desde (incluido), en céntimos. */
    minAmountCents: centsSchema.optional(),
    /** Monto hasta (incluido), en céntimos. */
    maxAmountCents: centsSchema.optional(),
    /** Descuento desde (incluido), en porcentaje. */
    minDiscountPercent: z.number().min(0).max(100).optional(),
  })
  .strict();

export type ApprovalConditions = z.infer<typeof approvalConditionsSchema>;

/** Datos del documento que se comparan con las condiciones. */
export interface ApprovalFacts {
  /** null = sin tope (p. ej. una promoción sin presupuesto). */
  readonly amountCents: number | null;
  /** null = no se puede calcular (p. ej. un monto fijo por unidad: depende del precio). */
  readonly discountPercent: number | null;
}

/**
 * ¿Se cumplen las condiciones? Lo desconocido se trata con **prudencia**: un monto sin tope
 * supera cualquier mínimo y ningún máximo; un descuento que no se puede calcular cuenta como
 * alto. Así un error de configuración (100 % de descuento, doc 03 §9) nunca se salta la aprobación.
 */
export function approvalConditionsMatch(conditions: ApprovalConditions, facts: ApprovalFacts): boolean {
  const { minAmountCents, maxAmountCents, minDiscountPercent } = conditions;
  if (minAmountCents !== undefined && facts.amountCents !== null && facts.amountCents < minAmountCents) {
    return false;
  }
  if (maxAmountCents !== undefined && (facts.amountCents === null || facts.amountCents > maxAmountCents)) {
    return false;
  }
  if (
    minDiscountPercent !== undefined &&
    facts.discountPercent !== null &&
    facts.discountPercent < minDiscountPercent
  ) {
    return false;
  }
  return true;
}

export interface SelectablePolicy {
  readonly name: string;
  readonly conditions: ApprovalConditions;
  readonly priority: number;
  /** Fechas de Lima (AAAA-MM-DD) incluidas; null = sin límite. */
  readonly validFrom: string | null;
  readonly validTo: string | null;
}

/**
 * Política que rige un documento: entre las vigentes cuyas condiciones se cumplen, la de mayor
 * prioridad (a igual prioridad, por nombre, para que el resultado no dependa del orden).
 * `null` = no necesita aprobación.
 */
export function selectApprovalPolicy<P extends SelectablePolicy>(
  policies: readonly P[],
  facts: ApprovalFacts,
  limaDate: string,
): P | null {
  const candidates = policies.filter(
    (policy) =>
      (policy.validFrom === null || policy.validFrom <= limaDate) &&
      (policy.validTo === null || limaDate <= policy.validTo) &&
      approvalConditionsMatch(policy.conditions, facts),
  );
  candidates.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  return candidates[0] ?? null;
}

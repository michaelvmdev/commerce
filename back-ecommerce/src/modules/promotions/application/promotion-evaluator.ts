import { Inject, Injectable } from '@nestjs/common';

import { CODE_NOT_FOUND, checkCandidate, GUEST_SHOPPER, normalizeCouponCode } from '../domain/eligibility';
import {
  type EngineCandidate,
  type EngineLine,
  type EngineResult,
  evaluatePromotions,
} from '../domain/promotion-engine';
import { PROMOTION_QUERIES, type PromotionQueries } from './ports';

/** Línea del carrito ya valorizada (solo las que se pueden comprar; sin regalos). */
export interface PromotionLineInput {
  readonly lineId: string;
  readonly variantId: string;
  readonly productId: string;
  /** Precio vigente con IGV. */
  readonly unitPriceCents: number;
  readonly quantity: number;
  readonly compareAtPriceCents: number | null;
}

export type CouponStatus = 'applied' | 'not_applied' | 'invalid';

/**
 * Estado de cada código ingresado: `invalid` = no se puede usar (no existe, vencido, sin
 * elegibilidad, límites); `not_applied` = válido pero hoy no da descuento (mínimo no alcanzado,
 * no combina…), se conserva por si el carrito cambia.
 */
export interface CouponOutcome {
  readonly code: string;
  readonly status: CouponStatus;
  readonly reason: string | null;
  readonly message: string | null;
  readonly details: Readonly<Record<string, unknown>> | null;
}

export interface PromotionEvaluation {
  readonly result: EngineResult;
  readonly coupons: readonly CouponOutcome[];
}

export interface EvaluationInput {
  readonly lines: readonly PromotionLineInput[];
  /** Códigos en el orden en que se ingresaron (el primero de pedido tiene preferencia). */
  readonly couponCodes: readonly string[];
  readonly customerId: string | null;
  readonly now: Date;
}

/**
 * Arma las candidatas (automáticas vigentes + las de los códigos) y corre el motor (doc 03 §6).
 * Máximo **un cupón de clase pedido** (doc 12 §6, decisión 1) y un código por promoción.
 */
@Injectable()
export class PromotionEvaluator {
  constructor(@Inject(PROMOTION_QUERIES) private readonly queries: PromotionQueries) {}

  async evaluate(input: EvaluationInput): Promise<PromotionEvaluation> {
    const normalized = input.couponCodes.map((raw) => ({ raw, code: normalizeCouponCode(raw) }));
    const lookup = normalized.flatMap(({ code }) => (code === null ? [] : [code]));
    const productIds = [...new Set(input.lines.map((line) => line.productId))];
    const [automatic, records, facts] = await Promise.all([
      this.queries.activeAutomatic(input.now),
      lookup.length === 0 ? Promise.resolve([]) : this.queries.couponCodes(lookup),
      productIds.length === 0 ? Promise.resolve(new Map()) : this.queries.productFacts(productIds),
    ]);
    const promotionIds = [...automatic.map((p) => p.id), ...records.map((r) => r.promotion.id)];
    const shopper =
      input.customerId === null
        ? GUEST_SHOPPER
        : await this.queries.shopper(input.customerId, [...new Set(promotionIds)]);

    const candidates: EngineCandidate[] = [];
    for (const promotion of automatic) {
      const check = checkCandidate(promotion, null, shopper, input.now);
      if (check.ok) candidates.push(check.candidate);
    }

    const invalid = new Map<string, CouponOutcome>();
    const seenPromotions = new Set<string>();
    let orderCoupon: string | null = null;
    for (const { raw, code } of normalized) {
      const label = code ?? raw;
      const record = code === null ? undefined : records.find((r) => r.code.code === code);
      if (record === undefined || record.promotion.trigger !== 'coupon') {
        invalid.set(label, outcome(label, 'invalid', CODE_NOT_FOUND));
        continue;
      }
      const check = checkCandidate(record.promotion, record.code, shopper, input.now);
      if (!check.ok) {
        invalid.set(label, outcome(label, 'invalid', check.problem));
        continue;
      }
      if (seenPromotions.has(record.promotion.id)) {
        invalid.set(
          label,
          outcome(label, 'invalid', {
            code: 'promotions.duplicate_promotion',
            message: 'Ya ingresaste un código de esta promoción',
          }),
        );
        continue;
      }
      if (record.promotion.promotionClass === 'order') {
        if (orderCoupon !== null) {
          invalid.set(
            label,
            outcome(label, 'invalid', {
              code: 'promotions.one_order_coupon',
              message: `Solo puedes usar un cupón de descuento por pedido: quita ${orderCoupon} para usar este`,
            }),
          );
          continue;
        }
        orderCoupon = label;
      }
      seenPromotions.add(record.promotion.id);
      candidates.push(check.candidate);
    }

    const lines: EngineLine[] = input.lines.map((line) => {
      const fact = facts.get(line.productId);
      return {
        lineId: line.lineId,
        variantId: line.variantId,
        productId: line.productId,
        categoryIds: fact?.categoryIds ?? [],
        brandId: fact?.brandId ?? null,
        tags: fact?.tags ?? [],
        unitPriceCents: line.unitPriceCents,
        quantity: line.quantity,
        discounted: line.compareAtPriceCents !== null && line.compareAtPriceCents > line.unitPriceCents,
      };
    });
    const result = evaluatePromotions(lines, candidates);

    const coupons = normalized.map(({ raw, code }): CouponOutcome => {
      const label = code ?? raw;
      const known = invalid.get(label);
      if (known !== undefined) return known;
      if (result.applied.some((a) => a.couponCode === label)) {
        return { code: label, status: 'applied', reason: null, message: null, details: null };
      }
      const rejected = result.rejected.find((r) => r.couponCode === label);
      return outcome(
        label,
        'not_applied',
        rejected ?? {
          code: 'promotions.no_benefit',
          message: 'Este código no da descuento sobre tu carrito actual',
        },
      );
    });
    return { result, coupons };
  }
}

function outcome(
  code: string,
  status: CouponStatus,
  problem: { code: string; message: string; details?: Readonly<Record<string, unknown>> },
): CouponOutcome {
  return { code, status, reason: problem.code, message: problem.message, details: problem.details ?? null };
}

import { Inject, Injectable } from '@nestjs/common';

import { CODE_NOT_FOUND, checkCandidate, GUEST_SHOPPER, normalizeCouponCode } from '../domain/eligibility';
import {
  type EngineCandidate,
  type EngineLine,
  type EngineResult,
  evaluatePromotions,
} from '../domain/promotion-engine';
import {
  evaluateShippingPromotions,
  type ShippingOffer,
  type ShippingPromotionResult,
} from '../domain/shipping-promotions';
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
  /** Descuentos de las líneas; `applied`, `rejected` y `hints` incluyen también las de envío. */
  readonly result: EngineResult;
  readonly coupons: readonly CouponOutcome[];
  readonly shipping: ShippingPromotionResult;
}

/** Destino elegido para cotizar el envío (módulo `shipping`). */
export interface ShippingRequest {
  readonly ubigeoCode: string;
  readonly selectedMethodId: string | null;
  /** Cotiza con la mercadería ya descontada (las tarifas por monto del pedido la usan). */
  quote(merchandiseNetCents: number): Promise<readonly ShippingOffer[]>;
}

export interface EvaluationInput {
  readonly lines: readonly PromotionLineInput[];
  /** Códigos en el orden en que se ingresaron (el primero de pedido tiene preferencia). */
  readonly couponCodes: readonly string[];
  readonly customerId: string | null;
  /** Correo del invitado en el checkout: revalida primera compra y usos por cliente. */
  readonly email?: string | null;
  readonly now: Date;
  /** null = sin destino: solo se informan las condiciones de las promociones de envío. */
  readonly shipping: ShippingRequest | null;
}

/**
 * Arma las candidatas (automáticas vigentes + las de los códigos) y corre el motor (doc 03 §6).
 * Máximo **un cupón de clase pedido** (doc 12 §6, decisión 1), uno de envío y un código por
 * promoción. Las de envío se evalúan después, con la cotización del destino elegido.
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
    const email = input.email ?? null;
    const shopper =
      input.customerId === null && email === null
        ? GUEST_SHOPPER
        : await this.queries.shopper({ customerId: input.customerId, email }, [...new Set(promotionIds)]);

    const candidates: EngineCandidate[] = [];
    for (const promotion of automatic) {
      const check = checkCandidate(promotion, null, shopper, input.now);
      if (check.ok) candidates.push(check.candidate);
    }

    const invalid = new Map<string, CouponOutcome>();
    const seenPromotions = new Set<string>();
    let orderCoupon: string | null = null;
    let shippingCoupon: string | null = null;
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
      if (record.promotion.promotionClass === 'shipping') {
        if (shippingCoupon !== null) {
          invalid.set(
            label,
            outcome(label, 'invalid', {
              code: 'promotions.one_shipping_coupon',
              message: `Solo puedes usar un cupón de envío por pedido: quita ${shippingCoupon} para usar este`,
            }),
          );
          continue;
        }
        shippingCoupon = label;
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
    const engine = evaluatePromotions(lines, candidates);

    // Envío (doc 03 §3.6): después de producto y pedido, con el destino y la cotización.
    const subtotal = lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
    const productDiscount = engine.applied
      .filter((applied) => applied.promotionClass === 'product')
      .reduce((sum, applied) => sum + applied.discountCents, 0);
    const offers = input.shipping === null ? [] : await input.shipping.quote(subtotal - engine.discountCents);
    const appliedIds = new Set(engine.applied.map((applied) => applied.promotionId));
    const shipping = evaluateShippingPromotions({
      candidates: candidates.filter((c) => c.promotion.promotionClass === 'shipping'),
      ubigeoCode: input.shipping?.ubigeoCode ?? null,
      offers,
      selectedMethodId: input.shipping?.selectedMethodId ?? null,
      merchandiseCents: subtotal - productDiscount,
      units: lines.reduce((sum, line) => sum + line.quantity, 0),
      applied: candidates.flatMap((c) => (appliedIds.has(c.promotion.id) ? [c.promotion] : [])),
    });
    const result: EngineResult = {
      ...engine,
      applied: [...engine.applied, ...(shipping.applied === null ? [] : [shipping.applied])],
      rejected: [...engine.rejected, ...shipping.rejected],
      hints: [...engine.hints, ...shipping.hints],
    };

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
    return { result, coupons, shipping };
  }
}

function outcome(
  code: string,
  status: CouponStatus,
  problem: { code: string; message: string; details?: Readonly<Record<string, unknown>> },
): CouponOutcome {
  return { code, status, reason: problem.code, message: problem.message, details: problem.details ?? null };
}

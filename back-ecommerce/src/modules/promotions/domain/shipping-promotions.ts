import {
  type AppliedPromotion,
  conditionsProblem,
  type EngineCandidate,
  type PromotionHint,
  type RejectedPromotion,
} from './promotion-engine';
import { type PromotionAction, type PromotionProps } from './promotion';
import { Money } from '@commerce/peru';

/**
 * Promociones de envío (doc 03 §3.6 y §5.1), puras y deterministas. Corren **después** de las de
 * producto y pedido, con el destino elegido y los métodos que cotizó `shipping`:
 * - Se combinan con las de producto y pedido, pero **no entre sí**: por método gana la de mayor
 *   descuento (empate: prioridad y código interno).
 * - Una exclusiva (de cualquier clase) no se combina: una de envío exclusiva solo aplica si no se
 *   aplicó ninguna de producto o pedido, y ninguna de envío aplica junto a una exclusiva aplicada.
 * - Las condiciones se miden sobre la mercadería después de los descuentos de producto (como las
 *   de pedido) y la restricción por destino, con prefijos de Ubigeo.
 * - Método elegido: el que pidió el cliente si sigue disponible; si no, el más barato ya con el
 *   descuento (empate: el orden de la cotización).
 */

export interface ShippingOffer {
  readonly methodId: string;
  readonly methodCode: string;
  /** Precio del envío con IGV, antes de promociones. */
  readonly priceCents: number;
}

export interface ShippingPromotionInput {
  readonly candidates: readonly EngineCandidate[];
  /** Distrito de entrega; null = todavía no lo eligió. */
  readonly ubigeoCode: string | null;
  /** Métodos cotizados, en el orden en que se muestran. */
  readonly offers: readonly ShippingOffer[];
  readonly selectedMethodId: string | null;
  /** Mercadería después de los descuentos de producto (base de las condiciones). */
  readonly merchandiseCents: number;
  readonly units: number;
  /** Promociones de producto y pedido ya aplicadas. */
  readonly applied: readonly PromotionProps[];
}

export interface ShippingOfferDiscount extends ShippingOffer {
  readonly discountCents: number;
  readonly promotionId: string | null;
  readonly couponCode: string | null;
}

export interface ShippingPromotionResult {
  readonly offers: readonly ShippingOfferDiscount[];
  readonly selectedMethodId: string | null;
  readonly applied: AppliedPromotion | null;
  readonly rejected: readonly RejectedPromotion[];
  readonly hints: readonly PromotionHint[];
}

type ShippingAction = Extract<PromotionAction, { type: 'free_shipping' | 'amount_off_shipping' }>;

export function evaluateShippingPromotions(input: ShippingPromotionInput): ShippingPromotionResult {
  const rejected: RejectedPromotion[] = [];
  const hints: PromotionHint[] = [];
  const reject = (
    candidate: EngineCandidate,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) =>
    rejected.push({
      promotionId: candidate.promotion.id,
      couponCode: candidate.couponCode,
      code,
      message,
      ...(details ? { details } : {}),
    });
  const exclusiveApplied = input.applied.find((promotion) => promotion.exclusive);

  /** Descuento de cada candidata viable por método. */
  const viable: { candidate: EngineCandidate; byMethod: Map<string, number> }[] = [];
  for (const candidate of [...input.candidates].sort(byPriorityThenCode)) {
    const { promotion } = candidate;
    if (exclusiveApplied !== undefined) {
      reject(
        candidate,
        'promotions.not_combinable',
        `No se puede combinar con la promoción ${exclusiveApplied.publicName}`,
      );
      continue;
    }
    if (promotion.exclusive && input.applied.length > 0) {
      reject(
        candidate,
        'promotions.not_combinable',
        `No se puede combinar con la promoción ${input.applied[0]!.publicName}`,
      );
      continue;
    }
    const problem = conditionsProblem(promotion, input.merchandiseCents, input.units);
    if (problem !== null) {
      reject(candidate, problem.rejection.code, problem.rejection.message, problem.rejection.details);
      if (candidate.couponCode === null && problem.missingCents !== undefined) {
        hints.push({
          promotionId: promotion.id,
          publicName: promotion.publicName,
          missingCents: problem.missingCents,
          message: `Te faltan ${Money.cents(problem.missingCents).format()} para obtener ${promotion.publicName}`,
        });
      }
      continue;
    }
    if (input.ubigeoCode === null) {
      reject(
        candidate,
        'promotions.shipping_not_selected',
        'Elige el distrito de entrega para aplicar esta promoción',
      );
      continue;
    }
    const prefixes = promotion.eligibility.ubigeoPrefixes;
    if (prefixes.length > 0 && !prefixes.some((prefix) => input.ubigeoCode!.startsWith(prefix))) {
      reject(
        candidate,
        'promotions.destination_not_eligible',
        'Esta promoción no aplica para envíos a tu distrito',
      );
      continue;
    }
    const action = promotion.action as ShippingAction;
    const eligible = input.offers.filter(
      (offer) => action.methodCodes.length === 0 || action.methodCodes.includes(offer.methodCode),
    );
    if (eligible.length === 0) {
      reject(
        candidate,
        'promotions.method_not_eligible',
        'Esta promoción no aplica a los métodos de envío disponibles para tu distrito',
        { methodCodes: action.methodCodes },
      );
      continue;
    }
    const byMethod = new Map<string, number>();
    for (const offer of eligible) {
      const off =
        action.type === 'free_shipping' ? offer.priceCents : Math.min(action.amountCents, offer.priceCents);
      const capped = candidate.capCents === null ? off : Math.min(off, candidate.capCents);
      if (capped > 0) byMethod.set(offer.methodCode, capped);
    }
    if (byMethod.size === 0) {
      reject(candidate, 'promotions.no_benefit', 'Este código no da descuento sobre tu envío actual');
      continue;
    }
    viable.push({ candidate, byMethod });
  }

  // Por método, la de mayor descuento (las candidatas ya vienen por prioridad y código).
  const offers: ShippingOfferDiscount[] = input.offers.map((offer) => {
    let best: { candidate: EngineCandidate; cents: number } | null = null;
    for (const { candidate, byMethod } of viable) {
      const cents = byMethod.get(offer.methodCode) ?? 0;
      if (cents > (best?.cents ?? 0)) best = { candidate, cents };
    }
    return {
      ...offer,
      discountCents: best?.cents ?? 0,
      promotionId: best?.candidate.promotion.id ?? null,
      couponCode: best?.candidate.couponCode ?? null,
    };
  });

  const selected =
    offers.find((offer) => offer.methodId === input.selectedMethodId) ??
    offers.reduce<ShippingOfferDiscount | null>(
      (cheapest, offer) =>
        cheapest === null ||
        offer.priceCents - offer.discountCents < cheapest.priceCents - cheapest.discountCents
          ? offer
          : cheapest,
      null,
    );

  let applied: AppliedPromotion | null = null;
  for (const { candidate, byMethod } of viable) {
    const { promotion } = candidate;
    if (selected !== null && selected.promotionId === promotion.id) {
      applied = {
        promotionId: promotion.id,
        code: promotion.code,
        publicName: promotion.publicName,
        promotionClass: 'shipping',
        couponCode: candidate.couponCode,
        discountCents: selected.discountCents,
      };
    } else if (selected !== null && byMethod.has(selected.methodCode)) {
      reject(
        candidate,
        'promotions.not_combinable',
        'Ya se aplica otra promoción de envío con un descuento mayor (no se combinan entre sí)',
      );
    } else {
      reject(candidate, 'promotions.method_not_eligible', 'Esta promoción aplica con otro método de envío', {
        methodCodes: [...byMethod.keys()],
      });
    }
  }

  return { offers, selectedMethodId: selected?.methodId ?? null, applied, rejected, hints };
}

const byPriorityThenCode = (a: EngineCandidate, b: EngineCandidate) =>
  b.promotion.priority - a.promotion.priority || a.promotion.code.localeCompare(b.promotion.code);

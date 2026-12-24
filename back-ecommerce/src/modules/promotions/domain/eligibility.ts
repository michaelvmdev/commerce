import { limaDate } from '@commerce/peru';

import type { EngineCandidate, RejectedPromotion } from './promotion-engine';
import type { PromotionProps } from './promotion';

/**
 * Antes del motor: ¿la promoción (y su código, si es cupón) puede aplicarse a este cliente ahora?
 * Vigencia, estado, elegibilidad, límites de uso y presupuesto (doc 03 §2.1, §4.3, §4.5). Los
 * mensajes son siempre específicos, salvo que un código asignado a otro cliente se informa como
 * inexistente (no revelar que existe).
 */

export type CouponKind = 'generic' | 'unique' | 'customer_bound' | 'referral';

export interface CouponCodeRecord {
  readonly id: string;
  readonly couponId: string;
  readonly promotionId: string;
  readonly kind: CouponKind;
  /** Normalizado (ver `normalizeCouponCode`). */
  readonly code: string;
  readonly customerId: string | null;
  readonly usedCount: number;
  readonly reservedCount: number;
  readonly usageLimitPerCode: number | null;
  readonly isActive: boolean;
  readonly expiresAt: Date | null;
}

/** Quién compra: cliente con cuenta (y su historial) o invitado. */
export interface Shopper {
  readonly customerId: string | null;
  /** Pedidos pagados previos (de un invitado: los de su correo, ya en el checkout). */
  readonly paidOrders: number;
  /** Canjes reservados o confirmados del cliente (o del correo del invitado) por promoción. */
  readonly usageByPromotion: ReadonlyMap<string, number>;
  /** Segmentos activos del cliente (doc 08 §3); un invitado no tiene. */
  readonly segmentIds?: ReadonlySet<string>;
}

export const GUEST_SHOPPER: Shopper = { customerId: null, paidOrders: 0, usageByPromotion: new Map() };

export const COUPON_CODE_PATTERN = /^[A-Z0-9_]{3,40}$/;

/**
 * Mayúsculas, sin espacios ni guiones de formato (`vrn-7kq2 m9xp` → `VRN7KQ2M9XP`); null si no
 * puede ser un código.
 */
export function normalizeCouponCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]+/g, '');
  return COUPON_CODE_PATTERN.test(code) ? code : null;
}

type Problem = Omit<RejectedPromotion, 'promotionId' | 'couponCode'>;
export type CandidateCheck = { ok: true; candidate: EngineCandidate } | { ok: false; problem: Problem };

const problem = (code: string, message: string, details?: Record<string, unknown>): CandidateCheck => ({
  ok: false,
  problem: { code, message, ...(details ? { details } : {}) },
});

/** dd/mm/aaaa en hora de Lima. */
function limaDay(date: Date): string {
  const [year, month, day] = limaDate(date).split('-');
  return `${day}/${month}/${year}`;
}

export const CODE_NOT_FOUND = { code: 'promotions.code_not_found', message: 'El código no existe' } as const;

/**
 * Comprueba una promoción (automática o activada por `coupon`) y devuelve la candidata con el tope
 * de descuento que aún admite (máximo por pedido y presupuesto restante).
 */
export function checkCandidate(
  promotion: PromotionProps,
  coupon: CouponCodeRecord | null,
  shopper: Shopper,
  now: Date,
): CandidateCheck {
  const what = coupon !== null ? 'El código' : 'La promoción';

  if (coupon !== null) {
    if (coupon.customerId !== null && coupon.customerId !== shopper.customerId) {
      return shopper.customerId === null
        ? problem('promotions.login_required', 'Inicia sesión para usar este código')
        : problem(CODE_NOT_FOUND.code, CODE_NOT_FOUND.message);
    }
    if (!coupon.isActive) return problem('promotions.inactive', 'Este código ya no está disponible');
    if (coupon.expiresAt !== null && coupon.expiresAt <= now) {
      return problem('promotions.expired', `El código expiró el ${limaDay(coupon.expiresAt)}`);
    }
    if (
      coupon.usageLimitPerCode !== null &&
      coupon.usedCount + coupon.reservedCount >= coupon.usageLimitPerCode
    ) {
      return problem('promotions.code_used_up', 'Este código ya fue usado');
    }
  }

  if (promotion.status !== 'active') {
    return problem('promotions.inactive', `${what} no está disponible`);
  }
  if (now < promotion.startsAt) {
    return problem('promotions.not_started', `${what} es válido desde el ${limaDay(promotion.startsAt)}`, {
      startsAt: promotion.startsAt.toISOString(),
    });
  }
  if (promotion.endsAt !== null && promotion.endsAt <= now) {
    return problem('promotions.expired', `${what} expiró el ${limaDay(promotion.endsAt)}`);
  }

  const { eligibility } = promotion;
  if (eligibility.requiresAccount && shopper.customerId === null) {
    return problem('promotions.login_required', 'Inicia sesión para usar esta promoción');
  }
  if (eligibility.customerIds.length > 0 && !eligibility.customerIds.includes(shopper.customerId!)) {
    return problem(CODE_NOT_FOUND.code, CODE_NOT_FOUND.message);
  }
  const segmentIds = eligibility.segmentIds ?? [];
  if (segmentIds.length > 0 && !segmentIds.some((id) => shopper.segmentIds?.has(id) === true)) {
    return problem('promotions.segment_only', `${what} no está disponible para tu cuenta`);
  }
  if (eligibility.firstOrderOnly && shopper.paidOrders > 0) {
    return problem('promotions.first_order_only', 'Solo es válido para tu primera compra');
  }

  if (
    promotion.usageLimitTotal !== null &&
    promotion.usedCount + promotion.reservedCount >= promotion.usageLimitTotal
  ) {
    return problem('promotions.usage_limit_reached', `${what} alcanzó su límite de usos`);
  }
  const used = shopper.usageByPromotion.get(promotion.id) ?? 0;
  if (promotion.usageLimitPerCustomer !== null && used >= promotion.usageLimitPerCustomer) {
    return problem(
      'promotions.already_used',
      promotion.usageLimitPerCustomer === 1
        ? `Ya usaste ${coupon !== null ? 'este código' : 'esta promoción'}`
        : `Ya usaste ${coupon !== null ? 'este código' : 'esta promoción'} ${promotion.usageLimitPerCustomer} veces (el máximo)`,
    );
  }

  const budgetLeft =
    promotion.budgetCents === null ? null : promotion.budgetCents - promotion.budgetUsedCents;
  if (budgetLeft !== null && budgetLeft <= 0) {
    return problem('promotions.budget_exhausted', `${what} se agotó`);
  }
  const caps = [promotion.maxDiscountCents, budgetLeft].filter((cap): cap is number => cap !== null);
  return {
    ok: true,
    candidate: {
      promotion,
      couponCode: coupon?.code ?? null,
      capCents: caps.length === 0 ? null : Math.min(...caps),
    },
  };
}

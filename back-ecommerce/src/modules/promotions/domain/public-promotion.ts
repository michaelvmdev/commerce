import { Money } from '@commerce/peru';

import {
  effectiveStatus,
  type OrderTier,
  type PromotionAction,
  type PromotionClass,
  type PromotionProps,
  type PromotionTrigger,
} from './promotion';

/**
 * Lo que la tienda muestra de una promoción (doc 03 §10, DL 1044): nombre, beneficio, duración,
 * unidades mínimas disponibles, condiciones y sus términos y condiciones. Nunca el código interno,
 * los códigos de cupón, el presupuesto ni los contadores.
 */

/** Versión publicada de los T&C, para enlazar a `/legal/<documentCode>/version/<versionNumber>`. */
export interface PromotionTermsRef {
  readonly documentCode: string;
  readonly title: string;
  readonly versionNumber: number;
}

/** `ended`: vencida o archivada; `paused`: suspendida por la tienda (puede volver). */
export type PublicPromotionStatus = 'active' | 'upcoming' | 'paused' | 'ended';

export interface PublicPromotion {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly promotionClass: PromotionClass;
  readonly trigger: PromotionTrigger;
  /** «20 % de descuento», «3x2», «Envío gratis»… */
  readonly benefit: string;
  readonly status: PublicPromotionStatus;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  /** DL 1044: unidades mínimas disponibles (null = la promoción no está limitada a un stock). */
  readonly minimumUnitsAvailable: number | null;
  readonly conditionLogic: 'all' | 'any';
  readonly minimumSubtotalCents: number | null;
  readonly minimumQuantity: number | null;
  /** Escalones de las escalonadas (vacío en las demás). */
  readonly tiers: readonly OrderTier[];
  readonly requiresAccount: boolean;
  readonly firstOrderOnly: boolean;
  /** Solo para ciertos clientes (lista cerrada o segmentos). */
  readonly restrictedAudience: boolean;
  /** Solo para envíos a ciertas zonas. */
  readonly restrictedDestinations: boolean;
  readonly shippingMethodCodes: readonly string[];
  readonly usageLimitPerCustomer: number | null;
  readonly maxApplicationsPerOrder: number | null;
  readonly maxDiscountCents: number | null;
  readonly excludeDiscountedItems: boolean;
  /** Si aplica a todo el catálogo o solo a ciertos productos (los detalla el T&C). */
  readonly appliesToSelectedProducts: boolean;
  readonly exclusive: boolean;
  readonly combinesWithProduct: boolean;
  readonly combinesWithOrder: boolean;
  readonly terms: PromotionTermsRef | null;
}

const money = (cents: number) => Money.cents(cents).format();

/** El beneficio en una frase, sin condiciones (esas van aparte). */
export function describeBenefit(action: PromotionAction): string {
  switch (action.type) {
    case 'percentage_off':
      return `${action.percent} % de descuento`;
    case 'amount_off_each':
      return `${money(action.amountCents)} de descuento por unidad`;
    case 'fixed_price':
      return `A ${money(action.priceCents)} cada uno`;
    case 'buy_x_get_y':
      return action.getPercent === 100
        ? `${action.buy + action.get}x${action.buy}`
        : `Compra ${action.buy} y lleva ${action.get} más con ${action.getPercent} % de descuento`;
    case 'percentage_off_order':
      return `${action.percent} % de descuento en tu pedido`;
    case 'amount_off_order':
      return `${money(action.amountCents)} de descuento en tu pedido`;
    case 'tiered_order': {
      const top = action.tiers.reduce<OrderTier | null>(
        (best, tier) => (best === null || tier.minSubtotalCents > best.minSubtotalCents ? tier : best),
        null,
      );
      if (top === null) return 'Descuento según el monto de tu pedido';
      const value = top.percent !== null ? `${top.percent} %` : money(top.amountCents ?? 0);
      return `Hasta ${value} de descuento según el monto de tu pedido`;
    }
    case 'free_shipping':
      return 'Envío gratis';
    case 'amount_off_shipping':
      return `${money(action.amountCents)} de descuento en el envío`;
  }
}

/** Promociones del sistema (canje de puntos, flujos de marketing): son cupones personales. */
const isManaged = (promotion: PromotionProps) => (promotion.managedBy ?? null) !== null;

const isRestricted = (promotion: PromotionProps) =>
  promotion.eligibility.customerIds.length > 0 || (promotion.eligibility.segmentIds ?? []).length > 0;

/**
 * ¿Se anuncia en `/promociones`? Las automáticas vigentes para cualquier cliente (las de un
 * segmento o una lista de clientes son ofertas dirigidas). Las de cupón se anuncian donde se
 * difunde el código; su ficha se puede abrir igual desde el carrito.
 */
export function isAnnounced(promotion: PromotionProps, now: Date): boolean {
  return (
    promotion.trigger === 'automatic' &&
    !isManaged(promotion) &&
    !isRestricted(promotion) &&
    effectiveStatus(promotion, now) === 'active'
  );
}

/**
 * ¿Se puede ver su ficha pública? Toda promoción que llegó a activarse (también pausada, vencida o
 * archivada: el cliente puede consultar las condiciones de una compra pasada), salvo las del sistema.
 * Un borrador o una que espera aprobación nunca se publicó.
 */
export function isPubliclyVisible(promotion: PromotionProps): boolean {
  if (isManaged(promotion)) return false;
  return promotion.status === 'active' || promotion.status === 'paused' || promotion.status === 'archived';
}

function publicStatus(promotion: PromotionProps, now: Date): PublicPromotionStatus {
  switch (effectiveStatus(promotion, now)) {
    case 'active':
      return 'active';
    case 'scheduled':
      return 'upcoming';
    case 'paused':
      return 'paused';
    default:
      return 'ended';
  }
}

export function toPublicPromotion(
  promotion: PromotionProps,
  terms: PromotionTermsRef | null,
  now: Date,
): PublicPromotion {
  const { action, conditions, eligibility } = promotion;
  const minimumSubtotal = conditions.find((c) => c.type === 'min_subtotal');
  const minimumQuantity = conditions.find((c) => c.type === 'min_quantity');
  return {
    id: promotion.id,
    name: promotion.publicName,
    description: promotion.description,
    promotionClass: promotion.promotionClass,
    trigger: promotion.trigger,
    benefit: describeBenefit(action),
    status: publicStatus(promotion, now),
    startsAt: promotion.startsAt,
    endsAt: promotion.endsAt,
    minimumUnitsAvailable: promotion.minimumUnitsAvailable,
    conditionLogic: promotion.conditionLogic,
    minimumSubtotalCents: minimumSubtotal?.type === 'min_subtotal' ? minimumSubtotal.amountCents : null,
    minimumQuantity: minimumQuantity?.type === 'min_quantity' ? minimumQuantity.quantity : null,
    tiers:
      action.type === 'tiered_order'
        ? [...action.tiers].sort((a, b) => a.minSubtotalCents - b.minSubtotalCents)
        : [],
    requiresAccount: eligibility.requiresAccount || eligibility.firstOrderOnly || isRestricted(promotion),
    firstOrderOnly: eligibility.firstOrderOnly,
    restrictedAudience: isRestricted(promotion),
    restrictedDestinations: eligibility.ubigeoPrefixes.length > 0,
    shippingMethodCodes:
      action.type === 'free_shipping' || action.type === 'amount_off_shipping' ? action.methodCodes : [],
    usageLimitPerCustomer: promotion.usageLimitPerCustomer,
    maxApplicationsPerOrder: promotion.maxApplicationsPerOrder,
    maxDiscountCents: promotion.maxDiscountCents,
    excludeDiscountedItems: promotion.excludeDiscountedItems,
    appliesToSelectedProducts: promotion.targets.length > 0,
    exclusive: promotion.exclusive,
    combinesWithProduct: promotion.combinesWithProduct,
    combinesWithOrder: promotion.combinesWithOrder,
    terms,
  };
}

/** Orden del listado: las que terminan antes primero; a igual fin, la de mayor prioridad. */
export function compareAnnounced(a: PromotionProps, b: PromotionProps): number {
  const endA = a.endsAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const endB = b.endsAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
  if (endA !== endB) return endA - endB;
  if (a.priority !== b.priority) return b.priority - a.priority;
  return a.publicName.localeCompare(b.publicName, 'es');
}

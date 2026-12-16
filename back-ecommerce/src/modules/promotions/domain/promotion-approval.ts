import { type ApprovalFacts } from '@commerce/contracts';

import { type PromotionDefinition } from './promotion';

/** Tipo de documento de las promociones en el motor de aprobaciones del ERP. */
export const PROMOTION_DOCUMENT_TYPE = 'ecommerce_promotion';

const round2 = (value: number) => Math.round(value * 100) / 100;
const ratio = (amountCents: number, baseCents: number) =>
  Math.min(100, round2((amountCents / baseCents) * 100));

/**
 * Porcentaje de descuento que se compara con las políticas (doc 17 §3.7). Cuando no se puede
 * saber sin el precio de cada producto (monto fijo por unidad, precio fijo, monto de pedido sin
 * mínimo) es `null`, y el motor lo trata como «supera el umbral» (conservador).
 */
export function promotionDiscountPercent(definition: PromotionDefinition): number | null {
  const action = definition.action;
  switch (action.type) {
    case 'percentage_off':
    case 'percentage_off_order':
      return action.percent;
    case 'buy_x_get_y':
      return round2((action.get * action.getPercent) / (action.buy + action.get));
    case 'tiered_order': {
      const percents = action.tiers.map((tier) =>
        tier.percent !== null
          ? tier.percent
          : tier.minSubtotalCents > 0
            ? ratio(tier.amountCents ?? 0, tier.minSubtotalCents)
            : null,
      );
      return percents.some((percent) => percent === null) ? null : Math.max(...(percents as number[]));
    }
    case 'amount_off_order': {
      const minimum = definition.conditions.find((condition) => condition.type === 'min_subtotal');
      return minimum?.type === 'min_subtotal' && minimum.amountCents > 0
        ? ratio(action.amountCents, minimum.amountCents)
        : null;
    }
    case 'amount_off_each':
    case 'fixed_price':
      return null;
    case 'free_shipping':
    case 'amount_off_shipping':
      // El envío no rebaja la mercadería: las políticas de descuento no la alcanzan.
      return 0;
  }
}

/** Hechos de la promoción para elegir la política: el presupuesto como monto y el descuento. */
export function promotionApprovalFacts(definition: PromotionDefinition): ApprovalFacts {
  return { amountCents: definition.budgetCents, discountPercent: promotionDiscountPercent(definition) };
}

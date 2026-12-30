import { notFound } from 'next/navigation';
import { type StorePromotionDto } from '@/generated/store/model';
import { ApiError } from '@/lib/api/problem';
import { formatDateTime, formatMoney } from '@/lib/format';
import { publicGet } from '@/lib/server/shop';

/**
 * Promociones de la tienda (doc 03 §10, DL 1044): cada anuncio muestra su duración, las unidades
 * mínimas disponibles, sus condiciones y el enlace a la versión publicada de sus T&C.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Las que se anuncian hoy; si el backend falla, la página dice que no hay en lugar de caer. */
export async function storePromotions(): Promise<readonly StorePromotionDto[]> {
  try {
    return await publicGet<StorePromotionDto[]>('/store/promotions', { tags: ['promotions'] });
  } catch (error) {
    if (error instanceof ApiError) return [];
    throw error;
  }
}

export async function storePromotion(id: string): Promise<StorePromotionDto> {
  if (!UUID.test(id)) notFound();
  try {
    return await publicGet<StorePromotionDto>(`/store/promotions/${id}`, {
      tags: ['promotions', `promotion:${id}`],
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 422)) notFound();
    throw error;
  }
}

export const promotionHref = (id: string) => `/promociones/${id}`;

/** Enlace a la versión de los T&C que rige la promoción (los textos publicados no cambian). */
export function termsHref(promotion: Pick<StorePromotionDto, 'terms'>): string | null {
  const { terms } = promotion;
  return terms === null ? null : `/legal/${terms.documentCode}/version/${terms.versionNumber}`;
}

/** «Del 01/12/2026, 00:00 al 31/12/2026, 00:00 (hora de Lima)». */
export function durationText(promotion: Pick<StorePromotionDto, 'startsAt' | 'endsAt'>): string {
  const from = formatDateTime(promotion.startsAt);
  if (promotion.endsAt === null) return `Desde el ${from} (hora de Lima)`;
  return `Del ${from} al ${formatDateTime(promotion.endsAt)} (hora de Lima)`;
}

/** DL 1044: la cantidad mínima de unidades se anuncia siempre que la promoción tenga stock limitado. */
export function stockText(promotion: Pick<StorePromotionDto, 'minimumUnitsAvailable'>): string | null {
  const units = promotion.minimumUnitsAvailable;
  if (units === null) return null;
  return `Stock mínimo disponible: ${units} ${units === 1 ? 'unidad' : 'unidades'}`;
}

export const STATUS_LABELS: Record<StorePromotionDto['status'], string> = {
  active: 'Vigente',
  upcoming: 'Próximamente',
  paused: 'Suspendida',
  ended: 'Finalizada',
};

/** Condiciones en frases cortas, en el orden en que el cliente las necesita. */
export function promotionConditions(promotion: StorePromotionDto): string[] {
  const lines: string[] = [];
  if (promotion.trigger === 'coupon') lines.push('Se aplica con un código de cupón.');
  else lines.push('Se aplica sola en el carrito cuando se cumplen las condiciones.');

  const thresholds: string[] = [];
  if (promotion.minimumSubtotalCents !== null) {
    thresholds.push(`una compra mínima de ${formatMoney(promotion.minimumSubtotalCents)}`);
  }
  if (promotion.minimumQuantity !== null) {
    thresholds.push(
      `al menos ${promotion.minimumQuantity} ${promotion.minimumQuantity === 1 ? 'unidad' : 'unidades'}`,
    );
  }
  if (thresholds.length > 0) {
    const joiner = promotion.conditionLogic === 'any' ? ' o ' : ' y ';
    lines.push(`Requiere ${thresholds.join(joiner)}.`);
  }
  for (const tier of promotion.tiers) {
    const value = tier.percent !== null ? `${tier.percent} %` : formatMoney(tier.amountCents ?? 0);
    lines.push(`Desde ${formatMoney(tier.minSubtotalCents)}: ${value} de descuento.`);
  }

  if (promotion.appliesToSelectedProducts) {
    lines.push('Solo para los productos indicados en los términos y condiciones.');
  }
  if (promotion.excludeDiscountedItems && promotion.promotionClass !== 'shipping') {
    lines.push('No aplica a productos que ya tienen precio rebajado.');
  }
  if (promotion.restrictedAudience) lines.push('Solo para clientes seleccionados.');
  else if (promotion.firstOrderOnly) lines.push('Solo en tu primera compra con cuenta.');
  else if (promotion.requiresAccount) lines.push('Necesitas iniciar sesión con tu cuenta.');
  if (promotion.restrictedDestinations) lines.push('Solo para envíos a ciertas zonas del país.');
  if (promotion.shippingMethodCodes.length > 0) lines.push('Solo con ciertos métodos de envío.');

  if (promotion.usageLimitPerCustomer !== null) {
    lines.push(
      promotion.usageLimitPerCustomer === 1
        ? 'Un uso por cliente.'
        : `Hasta ${promotion.usageLimitPerCustomer} usos por cliente.`,
    );
  }
  if (promotion.maxApplicationsPerOrder !== null) {
    lines.push(`Se aplica hasta ${promotion.maxApplicationsPerOrder} veces por pedido.`);
  }
  if (promotion.maxDiscountCents !== null) {
    lines.push(`Descuento máximo por pedido: ${formatMoney(promotion.maxDiscountCents)}.`);
  }

  if (promotion.exclusive) lines.push('No se acumula con otras promociones.');
  else if (promotion.promotionClass !== 'shipping') {
    const other =
      promotion.promotionClass === 'product' ? promotion.combinesWithOrder : promotion.combinesWithProduct;
    const kind =
      promotion.promotionClass === 'product' ? 'descuentos sobre el pedido' : 'descuentos por producto';
    lines.push(other ? `Se acumula con ${kind}.` : `No se acumula con ${kind}.`);
  }
  return lines;
}

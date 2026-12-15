import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { Money, splitTaxIncluded } from '@commerce/peru';
import { type CartLineProps, maxQuantity, quantityProblem, type QuantityRules } from './cart';

/**
 * Recálculo del carrito (doc 02 §4), puro y en el mismo orden siempre:
 *   1. validar líneas (vendible, precio vigente, reglas de cantidad, stock si se conoce)
 *   2. precio unitario vigente (lista de la tienda, con IGV)
 *   3–7. promociones, regalos, envío y medios de pago → módulos `promotions` y `shipping`
 *   8. desglose del IGV (los precios ya lo incluyen)
 *   9. totales y avisos por línea
 * Todo es provisional: el pedido congela los valores al confirmarse.
 */

export type TaxCategory = 'gravado' | 'exonerado' | 'inafecto';

/** Lo que la tienda ofrece hoy de una variante (proyección del catálogo y del ERP). */
export interface VariantOffer {
  readonly variantId: string;
  readonly productId: string;
  readonly sku: string;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly slug: string;
  readonly imageUrl: string | null;
  readonly options: readonly { readonly name: string; readonly value: string }[];
  /** Ficha publicada y producto y variante activos y vendibles en el ERP. */
  readonly sellable: boolean;
  /** Precio vigente con IGV de la lista de la tienda; null si no hay. */
  readonly priceCents: number | null;
  readonly compareAtPriceCents: number | null;
  readonly taxCategory: TaxCategory;
  readonly rules: QuantityRules;
  /** Unidades disponibles según el ERP; null = sin dato (no limita hasta la fase 3). */
  readonly availableQuantity: number | null;
  readonly allowBackorder: boolean;
  /** Peso unitario para cotizar el envío; null = sin dato. */
  readonly weightGrams: number | null;
}

export type LineIssue =
  | { readonly code: 'unavailable' }
  | { readonly code: 'price_changed'; readonly previousCents: number; readonly currentCents: number }
  | { readonly code: 'quantity_below_min'; readonly min: number }
  | { readonly code: 'quantity_above_max'; readonly max: number }
  | { readonly code: 'quantity_step'; readonly step: number }
  | { readonly code: 'insufficient_stock'; readonly available: number };

/** Avisos que impiden pasar al checkout (el cambio de precio solo informa). */
const BLOCKING: ReadonlySet<LineIssue['code']> = new Set([
  'unavailable',
  'quantity_below_min',
  'quantity_above_max',
  'quantity_step',
  'insufficient_stock',
]);

export interface PricedLine {
  readonly line: CartLineProps;
  readonly offer: VariantOffer | null;
  /** Precio vigente con IGV; null si la variante ya no se vende. */
  readonly unitPriceCents: number | null;
  readonly lineTotalCents: number | null;
  /** Descuento de promociones prorrateado a la línea (doc 03 §7). */
  readonly discountCents: number;
  /** Lo que se paga por la línea: total − descuento. */
  readonly netTotalCents: number | null;
  readonly issues: readonly LineIssue[];
}

export interface CartTotals {
  /** Unidades de las líneas que se pueden comprar. */
  readonly itemCount: number;
  readonly subtotalCents: number;
  /** Descuentos de promociones y cupones ya prorrateados a las líneas (módulo `promotions`). */
  readonly discountCents: number;
  /**
   * Envío del método elegido ya con su promoción (módulo `shipping`); null mientras no haya
   * destino o no se cubra. Se suma al total y, como servicio gravado, al desglose del IGV.
   */
  readonly shippingCents: number | null;
  readonly totalCents: number;
  /** Base imponible de lo gravado (valor de venta sin IGV). */
  readonly taxableCents: number;
  readonly igvCents: number;
  readonly exoneratedCents: number;
  readonly unaffectedCents: number;
}

export interface PricedCart {
  readonly lines: readonly PricedLine[];
  readonly savedForLater: readonly PricedLine[];
  readonly totals: CartTotals;
  readonly igvRateBasisPoints: number;
  /** Tiene líneas y ninguna con un aviso bloqueante. */
  readonly checkoutReady: boolean;
}

/**
 * Precio unitario vigente si se pueden pedir `quantity` unidades de la oferta; si no, por qué
 * (no se vende, sin precio o sin stock suficiente).
 */
export function sellablePrice(offer: VariantOffer | null, quantity: number): Result<number, DomainError> {
  if (offer === null || !offer.sellable || offer.priceCents === null) {
    return err(
      DomainError.businessRule('cart.variant_unavailable', 'Este producto no está disponible para la venta'),
    );
  }
  const available = stockLimit(offer);
  if (available !== null && quantity > available) {
    return err(
      DomainError.businessRule(
        'cart.insufficient_stock',
        available === 0 ? 'Producto agotado' : `Solo quedan ${available} unidades`,
        { available },
      ),
    );
  }
  return ok(offer.priceCents);
}

/** Unidades que se pueden pedir según el stock conocido; null si no limita. */
function stockLimit(offer: VariantOffer): number | null {
  if (offer.availableQuantity === null || offer.allowBackorder) return null;
  return Math.max(offer.availableQuantity, 0);
}

/**
 * `discounts`: descuento por id de línea que calculó el motor de promociones (pasos 3–5); el
 * IGV se desglosa sobre lo que efectivamente se paga por cada línea.
 */
export function priceCart(
  lines: readonly CartLineProps[],
  offers: ReadonlyMap<string, VariantOffer>,
  igvRateBasisPoints: number,
  discounts: ReadonlyMap<string, number> = new Map(),
  shippingCents: number | null = null,
): PricedCart {
  const active = lines
    .filter((line) => !line.savedForLater)
    .map((line) => priceLine(line, offers, true, discounts.get(line.id) ?? 0));
  const saved = lines.filter((line) => line.savedForLater).map((line) => priceLine(line, offers, false, 0));

  let itemCount = 0;
  let subtotal = 0;
  let discount = 0;
  let taxable = 0;
  let igv = 0;
  let exonerated = 0;
  let unaffected = 0;
  for (const priced of active) {
    if (priced.lineTotalCents === null || priced.netTotalCents === null || priced.offer === null) continue;
    itemCount += priced.line.quantity;
    subtotal += priced.lineTotalCents;
    discount += priced.discountCents;
    switch (priced.offer.taxCategory) {
      case 'gravado': {
        // Por línea, como el comprobante: base = total / (1 + tasa), IGV = total − base.
        const split = splitTaxIncluded(Money.cents(priced.netTotalCents), igvRateBasisPoints);
        taxable += split.base.cents;
        igv += split.tax.cents;
        break;
      }
      case 'exonerado':
        exonerated += priced.netTotalCents;
        break;
      case 'inafecto':
        unaffected += priced.netTotalCents;
        break;
    }
  }

  // El envío es un servicio gravado (⚠️ confirmar con el contador si se vende exonerado).
  const shipping = itemCount > 0 ? shippingCents : null;
  if (shipping !== null && shipping > 0) {
    const split = splitTaxIncluded(Money.cents(shipping), igvRateBasisPoints);
    taxable += split.base.cents;
    igv += split.tax.cents;
  }

  return {
    lines: active,
    savedForLater: saved,
    totals: {
      itemCount,
      subtotalCents: subtotal,
      discountCents: discount,
      shippingCents: shipping,
      totalCents: subtotal - discount + (shipping ?? 0),
      taxableCents: taxable,
      igvCents: igv,
      exoneratedCents: exonerated,
      unaffectedCents: unaffected,
    },
    igvRateBasisPoints,
    checkoutReady:
      active.length > 0 &&
      active.every((priced) => priced.issues.every((issue) => !BLOCKING.has(issue.code))),
  };
}

function priceLine(
  line: CartLineProps,
  offers: ReadonlyMap<string, VariantOffer>,
  inCart: boolean,
  discountCents: number,
): PricedLine {
  const offer = offers.get(line.variantId) ?? null;
  if (offer === null || !offer.sellable || offer.priceCents === null) {
    return {
      line,
      offer,
      unitPriceCents: null,
      lineTotalCents: null,
      discountCents: 0,
      netTotalCents: null,
      issues: [{ code: 'unavailable' }],
    };
  }
  const total = offer.priceCents * line.quantity;
  // Nunca más que el total de la línea (el motor ya lo garantiza; esto protege la suma).
  const discount = Math.min(Math.max(discountCents, 0), total);
  const issues: LineIssue[] = [];
  if (offer.priceCents !== line.unitPriceSnapshotCents) {
    issues.push({
      code: 'price_changed',
      previousCents: line.unitPriceSnapshotCents,
      currentCents: offer.priceCents,
    });
  }
  if (inCart && !line.isGift) {
    const problem = quantityProblem(line.quantity, offer.rules);
    if (problem?.code === 'cart.quantity_below_min')
      issues.push({ code: 'quantity_below_min', min: offer.rules.min });
    if (problem?.code === 'cart.quantity_above_max') {
      issues.push({ code: 'quantity_above_max', max: maxQuantity(offer.rules) });
    }
    if (problem?.code === 'cart.quantity_step')
      issues.push({ code: 'quantity_step', step: offer.rules.step });
    const available = stockLimit(offer);
    if (available !== null && line.quantity > available)
      issues.push({ code: 'insufficient_stock', available });
  }
  return {
    line,
    offer,
    unitPriceCents: offer.priceCents,
    lineTotalCents: total,
    discountCents: discount,
    netTotalCents: total - discount,
    issues,
  };
}

import { formatDate, formatMoney } from '@/lib/format';
import { type CartResponseDto, type DeliveryWindowDto, type LineIssueDto } from '@/generated/store/model';

/** Aviso de una línea del carrito en palabras del cliente. */
export function issueMessage(issue: LineIssueDto): string {
  switch (issue.code) {
    case 'unavailable':
      return 'Este producto ya no está a la venta. Quítalo para continuar.';
    case 'price_changed':
      return issue.previousCents !== undefined && issue.currentCents !== undefined
        ? `El precio cambió de ${formatMoney(issue.previousCents)} a ${formatMoney(issue.currentCents)}.`
        : 'El precio cambió desde que lo agregaste.';
    case 'quantity_below_min':
      return `La compra mínima es de ${issue.min ?? 1} unidades.`;
    case 'quantity_above_max':
      return `Puedes llevar hasta ${issue.max ?? 1} unidades.`;
    case 'quantity_step':
      return `Se vende en múltiplos de ${issue.step ?? 1}.`;
    case 'insufficient_stock':
      return issue.available === undefined || issue.available === 0
        ? 'No queda stock de este producto.'
        : `Solo quedan ${issue.available} unidades.`;
  }
}

/** El cambio de precio solo informa; los demás avisos bloquean el pago. */
export function isBlocking(issue: LineIssueDto): boolean {
  return issue.code !== 'price_changed';
}

/** «Llega entre el 02/01/2027 y el 05/01/2027» (o «el …» si es un solo día). */
export function deliveryLabel(delivery: DeliveryWindowDto): string {
  return delivery.from === delivery.to
    ? `Llega el ${formatDate(delivery.from)}`
    : `Llega entre el ${formatDate(delivery.from)} y el ${formatDate(delivery.to)}`;
}

/** Lo que falta para poder pagar, en orden; null si está listo. */
export function checkoutBlocker(cart: CartResponseDto): string | null {
  if (cart.lines.length === 0) return 'Tu carrito está vacío.';
  if (!cart.checkoutReady) return 'Revisa los avisos de los productos para continuar.';
  if (cart.shipping === null) return 'Elige el distrito de entrega para calcular el envío.';
  if (!cart.shipping.covered) return 'Todavía no hacemos envíos a ese distrito.';
  if (cart.shipping.selectedMethodId === null || cart.totals.shippingCents === null)
    return 'Elige un método de envío.';
  return null;
}

export function selectedShipping(cart: CartResponseDto) {
  return cart.shipping?.options.find((option) => option.methodId === cart.shipping?.selectedMethodId) ?? null;
}

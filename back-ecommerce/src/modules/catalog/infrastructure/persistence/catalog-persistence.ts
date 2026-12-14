/**
 * Lista de precios de venta de la tienda: el código de la lista general del ERP
 * (`price_lists.code` en erp_db), que llega tal cual en `PriceChanged`.
 */
export const DEFAULT_PRICE_LIST = 'DEFAULT';

/** `slug_redirects.entity_type` de las fichas de producto. */
export const PRODUCT_REDIRECT = 'product';

/** Precio vigente: ya empezó y no terminó. */
export function isCurrentPrice(price: { validFrom: Date | null; validTo: Date | null }, now: Date): boolean {
  return (
    (price.validFrom === null || price.validFrom <= now) && (price.validTo === null || price.validTo > now)
  );
}

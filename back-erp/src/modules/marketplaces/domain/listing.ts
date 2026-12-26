import { DomainError, err, ok, type Result } from '@commerce/kernel';

export type ListingStatus = 'active' | 'paused';
export type SyncStatus = 'pending' | 'synced' | 'failed';

export const LISTING_STATUSES: readonly ListingStatus[] = ['active', 'paused'];

/** Lo último que se envió al marketplace de una publicación. */
export interface PublishedOffer {
  readonly stock: number | null;
  readonly priceCents: number | null;
}

/** Lo que debería estar publicado. Sin precio vigente, la publicación no se puede enviar. */
export interface DesiredOffer {
  readonly stock: number;
  readonly priceCents: number | null;
}

/** Hechos con que se calcula la oferta de una variante. */
export interface OfferFacts {
  /** Disponible en línea de la variante (doc 13 §7) menos sus reservas de red. */
  readonly onlineAvailable: number;
  /** La variante sigue activa y vendible. */
  readonly sellable: boolean;
  /** Precio con IGV de la lista de la cuenta (o la `DEFAULT`) para 1 unidad. */
  readonly priceCents: number | null;
}

const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 3_600_000;

/** SKU con que el marketplace identifica la oferta: 1 a 80 caracteres visibles. */
export function normalizeExternalSku(raw: string): Result<string, DomainError> {
  const value = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (value.length === 0 || value.length > 80 || /[\u0000-\u001f\u007f]/.test(value)) {
    return err(
      DomainError.validation(
        'marketplaces.invalid_external_sku',
        'El SKU del marketplace debe tener de 1 a 80 caracteres',
      ),
    );
  }
  return ok(value);
}

/** Id de la publicación en el marketplace (null o vacío: aún sin enlazar). */
export function normalizeListingId(raw: string | null): Result<string | null, DomainError> {
  if (raw === null) return ok(null);
  const value = raw.trim();
  if (value.length === 0) return ok(null);
  if (value.length > 80) {
    return err(
      DomainError.validation(
        'marketplaces.invalid_listing_id',
        'El id de la publicación tiene hasta 80 caracteres',
      ),
    );
  }
  return ok(value);
}

/**
 * Stock que se publica (decisión 2): el disponible en línea menos el colchón de la cuenta, nunca
 * negativo. Una publicación pausada o una variante que ya no se vende publican 0.
 */
export function publishableStock(facts: OfferFacts, bufferUnits: number, status: ListingStatus): number {
  if (status === 'paused' || !facts.sellable) return 0;
  return Math.max(0, Math.floor(facts.onlineAvailable) - bufferUnits);
}

export function desiredOffer(facts: OfferFacts, bufferUnits: number, status: ListingStatus): DesiredOffer {
  return { stock: publishableStock(facts, bufferUnits, status), priceCents: facts.priceCents };
}

/**
 * Hay que enviar la oferta si nunca se publicó, si cambió el stock o el precio, o si quedó
 * pendiente o fallida (y ya toca reintentar).
 */
export function needsPush(input: {
  readonly published: PublishedOffer;
  readonly desired: DesiredOffer;
  readonly syncStatus: SyncStatus;
  readonly nextSyncAt: Date;
  readonly now: Date;
}): boolean {
  if (input.syncStatus !== 'synced') return input.nextSyncAt.getTime() <= input.now.getTime();
  return (
    input.published.stock !== input.desired.stock || input.published.priceCents !== input.desired.priceCents
  );
}

/** Espera exponencial tras un fallo: 30 s, 1 min, 2 min … hasta 1 h. */
export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(exponent, 20));
}

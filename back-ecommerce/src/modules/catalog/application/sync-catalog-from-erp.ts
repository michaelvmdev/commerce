import { type IntegrationEvent } from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';
import { type ErpProductSnapshot } from '../domain/erp-catalog-sync';

export interface ProcessedEventRef {
  readonly eventId: string;
  readonly eventType: string;
}

export interface ErpPriceSnapshot {
  readonly variantId: string;
  readonly priceListCode: string;
  readonly currency: string;
  readonly priceCents: number;
  readonly compareAtPriceCents: number | null;
  readonly minimumPriceCents: number | null;
  readonly taxCategory: 'gravado' | 'exonerado' | 'inafecto';
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly version: number;
}

export interface ErpStockSnapshot {
  readonly variantId: string;
  readonly onlineAvailable: number;
  readonly status: 'in_stock' | 'low_stock' | 'out_of_stock' | 'preorder' | 'backorder';
  readonly version: number;
}

/**
 * Puerto de salida: proyección del maestro del ERP en el catálogo. Cada método aplica el
 * cambio y registra el evento en `processed_events` en la MISMA transacción.
 */
export interface CatalogProjection {
  applyProduct(event: ProcessedEventRef, snapshot: ErpProductSnapshot): Promise<ErpEventOutcome>;
  /** `variant_missing`: el producto aún no llegó (no registra nada: el ERP reintenta). */
  applyPrice(event: ProcessedEventRef, price: ErpPriceSnapshot): Promise<ErpEventOutcome | 'variant_missing'>;
  /**
   * Disponible online por variante (guarda por versión). Aplica las conocidas; si falta alguna
   * devuelve sus ids sin registrar el evento, para que el ERP lo reintente.
   */
  applyStock(
    event: ProcessedEventRef,
    items: readonly ErpStockSnapshot[],
  ): Promise<ErpEventOutcome | { readonly missing: readonly string[] }>;
}

export const CATALOG_PROJECTION = Symbol('CatalogProjection');

/** Consume `ProductCreated`, `ProductUpdated`, `PriceChanged` y `StockUpdated` del ERP. */
export class SyncCatalogFromErp implements ErpEventHandler {
  readonly eventTypes = ['ProductCreated', 'ProductUpdated', 'PriceChanged', 'StockUpdated'] as const;

  constructor(private readonly projection: CatalogProjection) {}

  async handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>> {
    const ref = { eventId: event.eventId, eventType: event.eventType };
    switch (event.eventType) {
      case 'ProductCreated':
      case 'ProductUpdated':
        // Creado y actualizado traen la foto completa: se tratan igual (upsert por versión).
        return ok(await this.projection.applyProduct(ref, event.payload));
      case 'PriceChanged': {
        const outcome = await this.projection.applyPrice(ref, event.payload);
        if (outcome === 'variant_missing') {
          return err(
            DomainError.conflict(
              'catalog.variant_not_synced',
              'La variante aún no existe en el catálogo; el ERP reintentará cuando llegue el producto.',
              { variantId: event.payload.variantId },
            ),
          );
        }
        return ok(outcome);
      }
      case 'StockUpdated': {
        const outcome = await this.projection.applyStock(ref, event.payload.items);
        if (typeof outcome === 'object') {
          return err(
            DomainError.conflict(
              'catalog.variant_not_synced',
              'Hay variantes que aún no existen en el catálogo; el ERP reintentará.',
              { variantIds: outcome.missing },
            ),
          );
        }
        return ok(outcome);
      }
      default:
        return err(
          DomainError.businessRule(
            'integration.unsupported_event',
            `El catálogo no procesa ${event.eventType}.`,
          ),
        );
    }
  }
}

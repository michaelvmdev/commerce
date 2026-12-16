import { createIntegrationEvent, stockUpdatedV1 } from '@commerce/contracts';
import { type IdGenerator } from '@commerce/kernel';
import { onlineStockStatus } from '../domain/availability';
import { type OutboxMessage } from '../domain/repositories';

export interface StockChange {
  readonly variantId: string;
  /** Lo que la tienda puede vender (disponible online − reservas de red). */
  readonly sellable: number;
  /** `stock_summaries.version` después del cambio: el e-commerce ignora versiones viejas. */
  readonly version: number;
}

/** Cambios masivos (un saldo inicial de cientos de SKUs) viajan en lotes (doc 13 §16). */
const BATCH = 200;

/** `StockUpdated@1` para el outbox, en lotes de hasta 200 SKUs. */
export function stockUpdatedOutbox(
  changes: readonly StockChange[],
  ids: IdGenerator,
  occurredAt: Date,
): OutboxMessage[] {
  const records: OutboxMessage[] = [];
  for (let start = 0; start < changes.length; start += BATCH) {
    const batch = changes.slice(start, start + BATCH);
    const [first] = batch;
    const event = createIntegrationEvent(
      stockUpdatedV1,
      { eventId: ids.next(), occurredAt },
      {
        items: batch.map((change) => ({
          variantId: change.variantId,
          onlineAvailable: change.sellable,
          status: onlineStockStatus(change.sellable),
          version: change.version,
        })),
      },
    );
    records.push({
      eventId: event.eventId,
      eventType: event.eventType,
      eventVersion: event.eventVersion,
      aggregateType: 'StockSummary',
      aggregateId: batch.length === 1 && first !== undefined ? first.variantId : 'batch',
      payload: event.payload,
      occurredAt,
    });
  }
  return records;
}

import { type IntegrationEvent } from '@commerce/contracts';
import {
  priceChanged,
  productCreated,
  productUpdated,
  settingsChanged,
  VARIANT_M,
} from '../../../../test/support/erp-events';
import { type ErpProductSnapshot } from '../domain/erp-catalog-sync';
import {
  type CatalogProjection,
  type ErpPriceSnapshot,
  type ProcessedEventRef,
  SyncCatalogFromErp,
} from './sync-catalog-from-erp';

class RecordingProjection implements CatalogProjection {
  readonly products: [ProcessedEventRef, ErpProductSnapshot][] = [];
  readonly prices: [ProcessedEventRef, ErpPriceSnapshot][] = [];
  priceOutcome: 'applied' | 'variant_missing' = 'applied';

  async applyProduct(event: ProcessedEventRef, snapshot: ErpProductSnapshot) {
    this.products.push([event, snapshot]);
    return 'applied' as const;
  }

  async applyPrice(event: ProcessedEventRef, price: ErpPriceSnapshot) {
    this.prices.push([event, price]);
    return this.priceOutcome;
  }
}

describe('SyncCatalogFromErp', () => {
  it('declara los eventos que consume', () => {
    expect(new SyncCatalogFromErp(new RecordingProjection()).eventTypes).toEqual([
      'ProductCreated',
      'ProductUpdated',
      'PriceChanged',
    ]);
  });

  it('trata ProductCreated y ProductUpdated como una foto completa del producto', async () => {
    const projection = new RecordingProjection();
    const sync = new SyncCatalogFromErp(projection);
    const created = productCreated();
    const updated = productUpdated({ version: 1, name: 'Polo Niño' });

    await expect(sync.handle(created)).resolves.toEqual({ ok: true, value: 'applied' });
    await expect(sync.handle(updated)).resolves.toEqual({ ok: true, value: 'applied' });

    expect(projection.products.map(([ref, snapshot]) => [ref.eventType, snapshot.version])).toEqual([
      ['ProductCreated', 0],
      ['ProductUpdated', 1],
    ]);
    expect(projection.products[0]![0].eventId).toBe(created.eventId);
  });

  it('aplica precios y pide reintento (409) si la variante aún no llegó', async () => {
    const projection = new RecordingProjection();
    const sync = new SyncCatalogFromErp(projection);

    await expect(sync.handle(priceChanged())).resolves.toEqual({ ok: true, value: 'applied' });
    expect(projection.prices[0]![1]).toMatchObject({ variantId: VARIANT_M, priceCents: 4990 });

    projection.priceOutcome = 'variant_missing';
    const result = await sync.handle(priceChanged());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        kind: 'conflict',
        code: 'catalog.variant_not_synced',
        details: { variantId: VARIANT_M },
      });
    }
  });

  it('rechaza eventos que no le corresponden', async () => {
    const result = await new SyncCatalogFromErp(new RecordingProjection()).handle(
      settingsChanged() as IntegrationEvent,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'integration.unsupported_event' } });
  });
});

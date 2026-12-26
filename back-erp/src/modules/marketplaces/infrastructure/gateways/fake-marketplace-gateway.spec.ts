import { FakeMarketplaceGateway, StaticMarketplaceGateways } from './fake-marketplace-gateway';

const FAL = { code: 'FAL', provider: 'fake' as const };
const NOTICE = {
  externalOrderId: 'ORD-1',
  carrierName: 'Olva',
  trackingNumber: 'G-1',
  trackingUrl: null,
  dispatchedAt: new Date('2026-12-26T15:00:00.000Z'),
};

describe('FakeMarketplaceGateway', () => {
  it('acepta ofertas con su id, rechaza los SKU marcados y deja de rechazarlos', async () => {
    const gateway = new FakeMarketplaceGateway();
    gateway.failSku('MALO');
    const offers = [
      { externalSku: 'POLO-M', externalListingId: null, stock: 3, priceCents: 5_900 },
      { externalSku: 'POLO-L', externalListingId: 'ML-9', stock: 1, priceCents: 5_900 },
      { externalSku: 'MALO', externalListingId: null, stock: 1, priceCents: 100 },
    ];
    const results = await gateway.pushOffers(FAL, offers);
    expect(results.map((r) => r.ok)).toEqual([true, true, false]);
    expect(gateway.offerOf('FAL', 'POLO-M')?.externalListingId).toBe('FAKE-POLO-M');
    expect(gateway.offerOf('FAL', 'POLO-L')?.externalListingId).toBe('ML-9');
    expect(gateway.offerOf('OTRA', 'POLO-M')).toBeUndefined();
    gateway.failSku('MALO', false);
    const [again] = await gateway.pushOffers(FAL, [offers[2]!]);
    expect(again?.ok).toBe(true);
  });

  it('entrega los pedidos desde el cursor, falla cuando se le pide y guarda los despachos', async () => {
    const gateway = new FakeMarketplaceGateway();
    expect(await gateway.fetchOrders(FAL, null)).toEqual({ orders: [], cursor: '0' });
    gateway.enqueueOrder('FAL', { id: 1 });
    gateway.enqueueOrder('FAL', { id: 2 });
    expect(await gateway.fetchOrders(FAL, null)).toEqual({ orders: [{ id: 1 }, { id: 2 }], cursor: '2' });
    expect(await gateway.fetchOrders(FAL, '1')).toEqual({ orders: [{ id: 2 }], cursor: '2' });
    expect((await gateway.fetchOrders(FAL, 'basura')).orders).toHaveLength(2);
    gateway.failNextFetch();
    await expect(gateway.fetchOrders(FAL, null)).rejects.toThrow('Marketplace no disponible');
    gateway.failNextFetch(2);
    await expect(gateway.fetchOrders(FAL, null)).rejects.toThrow();
    await expect(gateway.fetchOrders(FAL, null)).rejects.toThrow();
    expect((await gateway.fetchOrders(FAL, '2')).orders).toEqual([]);

    await gateway.confirmShipment(FAL, NOTICE);
    expect(gateway.shipmentsOf('FAL')).toEqual([NOTICE]);
    expect(gateway.shipmentsOf('MLP')).toEqual([]);
  });

  it('solo el proveedor fake tiene adaptador', () => {
    const fake = new FakeMarketplaceGateway();
    const gateways = new StaticMarketplaceGateways(fake);
    expect(gateways.for('fake')).toBe(fake);
    expect(gateways.for('mercadolibre')).toBeNull();
  });
});

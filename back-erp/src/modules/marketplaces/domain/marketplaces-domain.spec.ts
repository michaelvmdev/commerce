import {
  desiredOffer,
  needsPush,
  normalizeExternalSku,
  normalizeListingId,
  publishableStock,
  retryDelayMs,
} from './listing';
import { MarketplaceAccount } from './marketplace-account';
import { buildSale, type LineMatch, orderTotal, readOrderData, taxIncluded } from './marketplace-order';

const settings = {
  name: 'Falabella',
  isActive: true,
  stockBufferUnits: 2,
  priceListId: null,
  settlementDays: 15,
};

const validOrder = (overrides: Record<string, unknown> = {}) => ({
  externalOrderId: 'ORD-1001',
  placedAt: '2026-12-20T15:00:00.000Z',
  invoiceKind: 'boleta',
  buyer: { documentType: 'dni', documentNumber: '12345678', name: 'Ana Pérez', email: 'ANA@example.com' },
  shipTo: {
    recipientName: 'Ana Pérez',
    phone: '987654321',
    ubigeoCode: '150122',
    addressLine1: 'Av. Larco 123',
  },
  shippingCents: 1_000,
  commissionCents: 1_500,
  lines: [{ externalSku: 'POLO-M', quantity: 2, unitPriceCents: 5_900, discountCents: 800 }],
  ...overrides,
});

describe('MarketplaceAccount', () => {
  it('normaliza el código y deriva el proveedor de la cuenta por cobrar', () => {
    const account = MarketplaceAccount.create({ ...settings, id: 'a', code: ' fal ', provider: 'fake' });
    expect(account.ok && account.value.code).toBe('FAL');
    expect(account.ok && account.value.receivableProvider).toBe('fal');
  });

  it.each([
    ['WEB', 'fake', 'code'],
    ['1AB', 'fake', 'code'],
    ['FAL', 'amazon', 'provider'],
  ])('rechaza el código %s con el proveedor %s', (code, provider, field) => {
    const account = MarketplaceAccount.create({ ...settings, id: 'a', code, provider });
    expect(!account.ok && account.error.details).toEqual({ field });
  });

  it('valida nombre, colchón y plazo; update sube la versión', () => {
    const created = MarketplaceAccount.create({ ...settings, id: 'a', code: 'FAL', provider: 'fake' });
    if (!created.ok) throw new Error('debía crearse');
    const account = created.value;
    expect(account.update({ ...settings, stockBufferUnits: -1 }).ok).toBe(false);
    expect(account.update({ ...settings, settlementDays: 121 }).ok).toBe(false);
    expect(account.update({ ...settings, name: 'X' }).ok).toBe(false);
    expect(account.update({ ...settings, name: '  Falabella PE  ' }).ok).toBe(true);
    expect(account.snapshot().name).toBe('Falabella PE');
    expect(account.version).toBe(1);
  });
});

describe('publicaciones', () => {
  const facts = { onlineAvailable: 10.5, sellable: true, priceCents: 5_900 };

  it('publica el disponible en línea menos el colchón, nunca negativo', () => {
    expect(publishableStock(facts, 2, 'active')).toBe(8);
    expect(publishableStock(facts, 20, 'active')).toBe(0);
    expect(publishableStock(facts, 0, 'paused')).toBe(0);
    expect(publishableStock({ ...facts, sellable: false }, 0, 'active')).toBe(0);
    expect(desiredOffer(facts, 2, 'active')).toEqual({ stock: 8, priceCents: 5_900 });
  });

  it('envía solo lo que cambió o lo que toca reintentar', () => {
    const now = new Date('2026-12-20T10:00:00Z');
    const desired = { stock: 8, priceCents: 5_900 };
    const base = { desired, now, nextSyncAt: now };
    expect(needsPush({ ...base, published: { stock: 8, priceCents: 5_900 }, syncStatus: 'synced' })).toBe(
      false,
    );
    expect(needsPush({ ...base, published: { stock: 7, priceCents: 5_900 }, syncStatus: 'synced' })).toBe(
      true,
    );
    expect(needsPush({ ...base, published: { stock: 8, priceCents: 5_000 }, syncStatus: 'synced' })).toBe(
      true,
    );
    expect(needsPush({ ...base, published: { stock: null, priceCents: null }, syncStatus: 'pending' })).toBe(
      true,
    );
    expect(
      needsPush({
        ...base,
        published: { stock: 8, priceCents: 5_900 },
        syncStatus: 'failed',
        nextSyncAt: new Date(now.getTime() + 1),
      }),
    ).toBe(false);
  });

  it('reintenta con espera exponencial hasta 1 h', () => {
    expect(retryDelayMs(1)).toBe(30_000);
    expect(retryDelayMs(2)).toBe(60_000);
    expect(retryDelayMs(30)).toBe(3_600_000);
  });

  it('valida el SKU y el id de la publicación', () => {
    expect(normalizeExternalSku('  POLO-M ')).toEqual({ ok: true, value: 'POLO-M' });
    expect(normalizeExternalSku('').ok).toBe(false);
    expect(normalizeExternalSku('A\u0001').ok).toBe(false);
    expect(normalizeListingId('  ')).toEqual({ ok: true, value: null });
    expect(normalizeListingId(null)).toEqual({ ok: true, value: null });
    expect(normalizeListingId('x'.repeat(81)).ok).toBe(false);
  });
});

describe('pedidos de marketplace', () => {
  it('lee y normaliza un pedido válido', () => {
    const data = readOrderData(validOrder());
    if (!data.ok) throw new Error(JSON.stringify(data.error.details));
    expect(data.value.buyer.email).toBe('ana@example.com');
    expect(data.value.status).toBe('paid');
    expect(orderTotal(data.value)).toBe(5_900 * 2 - 800 + 1_000);
  });

  it('reúne todos los errores por campo', () => {
    const data = readOrderData(
      validOrder({
        invoiceKind: 'factura',
        buyer: { documentType: 'dni', documentNumber: '123', name: 'A', email: 'x' },
        shipTo: { recipientName: 'Ana', phone: '98', ubigeoCode: '15A122', addressLine1: 'Av' },
        lines: [{ externalSku: 'P', quantity: 0, unitPriceCents: 100, discountCents: 200 }],
      }),
    );
    expect(data.ok).toBe(false);
    const fields = !data.ok
      ? (data.error.details as { issues: { field: string }[] }).issues.map((i) => i.field)
      : [];
    expect(fields).toEqual(
      expect.arrayContaining([
        'buyer.name',
        'buyer.email',
        'buyer.documentNumber',
        'buyer.documentType',
        'buyer.fiscalAddress',
        'shipTo.phone',
        'shipTo.ubigeoCode',
        'shipTo.addressLine1',
        'lines[0].quantity',
      ]),
    );
  });

  it('rechaza sin líneas, con fecha inválida o con comisión mayor que el total', () => {
    expect(readOrderData(validOrder({ lines: [] })).ok).toBe(false);
    expect(readOrderData(validOrder({ placedAt: 'ayer' })).ok).toBe(false);
    expect(readOrderData(validOrder({ commissionCents: 1_000_000 })).ok).toBe(false);
    expect(readOrderData('no es un pedido').ok).toBe(false);
  });

  it('calcula el IGV incluido', () => {
    expect(taxIncluded(11_800, 'gravado', 1_800)).toBe(1_800);
    expect(taxIncluded(11_800, 'exonerado', 1_800)).toBe(0);
    expect(taxIncluded(0, 'gravado', 1_800)).toBe(0);
  });

  describe('buildSale', () => {
    const data = readOrderData(validOrder());
    if (!data.ok) throw new Error('pedido inválido');
    const match: LineMatch = {
      variantId: 'v1',
      sku: 'POLO-ROJ-M',
      name: 'Polo rojo M',
      taxCategory: 'gravado',
    };
    const input = {
      number: 'MKT-000001',
      accountCode: 'FAL',
      marketplaceOrderId: 'mo-1',
      data: data.value,
      matches: new Map([['POLO-M', match]]),
      ubigeo: { department: 'LIMA', province: 'LIMA', district: 'MIRAFLORES' },
      igvBasisPoints: 1_800,
      receivedAt: new Date('2026-12-20T15:05:00Z'),
    };

    it('arma el pedido de venta con IGV por línea, envío y cobro del marketplace', () => {
      const sale = buildSale(input);
      if (!sale.ok) throw new Error(sale.error.message);
      expect(sale.value.lines).toEqual([
        expect.objectContaining({
          externalLineId: 'mo-1:1',
          variantId: 'v1',
          description: 'Polo rojo M',
          totalCents: 11_000,
          taxCents: 1_678,
        }),
      ]);
      expect(sale.value.shipping).toEqual(
        expect.objectContaining({ methodCode: 'marketplace', priceCents: 1_000 }),
      );
      expect(sale.value.totals).toEqual({
        itemsSubtotalCents: 11_800,
        discountCents: 800,
        shippingCents: 1_000,
        taxCents: 1_678 + 153,
        totalCents: 12_000,
      });
      expect(sale.value.payment).toEqual(
        expect.objectContaining({
          paymentId: 'FAL:ORD-1001',
          provider: 'fal',
          chargeId: 'ORD-1001',
          feeCents: 1_500,
        }),
      );
      expect(sale.value.buyer.phone).toBe('987654321');
      expect(sale.value.shipTo.district).toBe('MIRAFLORES');
    });

    it('sin envío no hay método; SKU o Ubigeo desconocidos → error', () => {
      const free = readOrderData(validOrder({ shippingCents: 0 }));
      if (!free.ok) throw new Error('pedido inválido');
      const sale = buildSale({ ...input, data: free.value });
      expect(sale.ok && sale.value.shipping).toBeNull();
      const unknown = buildSale({ ...input, matches: new Map() });
      expect(!unknown.ok && unknown.error.code).toBe('marketplaces.listing_not_found');
      const noUbigeo = buildSale({ ...input, ubigeo: null });
      expect(!noUbigeo.ok && noUbigeo.error.code).toBe('marketplaces.invalid_order');
    });
  });
});

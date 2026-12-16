import {
  createIntegrationEvent,
  priceChangedV1,
  productCreatedV1,
  productUpdatedV1,
  settingsChangedV1,
  stockUpdatedV1,
} from '@commerce/contracts';

/** Eventos del ERP válidos según su contrato, para pruebas del consumidor. */

export const PRODUCT_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000a001';
export const VARIANT_M = '0193a1b2-c3d4-7e5f-8a6b-00000000b001';
export const VARIANT_L = '0193a1b2-c3d4-7e5f-8a6b-00000000b002';

let sequence = 0;
export function nextEventId(): string {
  sequence += 1;
  return `0193a1b2-c3d4-7e5f-8a6b-${sequence.toString(16).padStart(12, '0')}`;
}

type ProductPayload = Parameters<typeof createIntegrationEvent<typeof productCreatedV1>>[2];
type PricePayload = Parameters<typeof createIntegrationEvent<typeof priceChangedV1>>[2];

export function productPayload(overrides: Partial<ProductPayload> = {}): ProductPayload {
  return {
    productId: PRODUCT_ID,
    name: 'Polo Niño Algodón',
    kind: 'variant',
    status: 'active',
    version: 0,
    variants: [
      {
        variantId: VARIANT_M,
        sku: 'POLO-NINO-M',
        name: 'Polo Niño Algodón - M / Rojo',
        optionValues: { Talla: 'M', Color: 'Rojo' },
        taxCategory: 'gravado',
        isSellable: true,
        weightGrams: 180,
        status: 'active',
      },
      {
        variantId: VARIANT_L,
        sku: 'POLO-NINO-L',
        name: 'Polo Niño Algodón - L / Rojo',
        optionValues: { Talla: 'L', Color: 'Rojo' },
        taxCategory: 'gravado',
        isSellable: true,
        weightGrams: 200,
        status: 'active',
      },
    ],
    ...overrides,
  };
}

export function productCreated(overrides: Partial<ProductPayload> = {}, eventId = nextEventId()) {
  return createIntegrationEvent(
    productCreatedV1,
    { eventId, occurredAt: new Date() },
    productPayload(overrides),
  );
}

export function productUpdated(overrides: Partial<ProductPayload> = {}, eventId = nextEventId()) {
  return createIntegrationEvent(
    productUpdatedV1,
    { eventId, occurredAt: new Date() },
    productPayload(overrides),
  );
}

export function priceChanged(overrides: Partial<PricePayload> = {}, eventId = nextEventId()) {
  return createIntegrationEvent(
    priceChangedV1,
    { eventId, occurredAt: new Date() },
    {
      variantId: VARIANT_M,
      priceListCode: 'DEFAULT',
      currency: 'PEN',
      priceCents: 4990,
      compareAtPriceCents: 5990,
      minimumPriceCents: null,
      taxCategory: 'gravado',
      validFrom: '2026-12-13T15:00:00.000Z',
      validTo: null,
      version: 1,
      ...overrides,
    },
  );
}

export function settingsChanged(eventId = nextEventId()) {
  return createIntegrationEvent(
    settingsChangedV1,
    { eventId, occurredAt: new Date() },
    {
      changes: [
        { kind: 'tax_parameter', key: 'igv_rate', value: 0.18, validFrom: '2026-01-01', validTo: null },
      ],
    },
  );
}

type StockItem = {
  variantId: string;
  onlineAvailable: number;
  status: 'in_stock' | 'low_stock' | 'out_of_stock';
  version: number;
};

export function stockUpdated(
  items: StockItem[] = [{ variantId: VARIANT_M, onlineAvailable: 12, status: 'in_stock', version: 1 }],
  eventId = nextEventId(),
) {
  return createIntegrationEvent(stockUpdatedV1, { eventId, occurredAt: new Date() }, { items });
}

import {
  createIntegrationEvent,
  priceChangedV1,
  productCreatedV1,
  productUpdatedV1,
} from '@commerce/contracts';
import { type IdGenerator } from '@commerce/kernel';
import { type Product } from '../domain/product';
import { type OutboxMessage } from '../domain/repositories';
import { type VariantPrice } from '../domain/variant-price';

/**
 * Traduce el agregado a eventos de integración (contratos de `@commerce/contracts`, validados
 * al crearlos) listos para el outbox. El e-commerce ignora eventos con `version` menor.
 */
export function productOutbox(product: Product, ids: IdGenerator, occurredAt: Date): OutboxMessage[] {
  const schema = product.isNew ? productCreatedV1 : productUpdatedV1;
  const event = createIntegrationEvent(
    schema,
    { eventId: ids.next(), occurredAt },
    {
      productId: product.id,
      name: product.name,
      kind: product.kind,
      status: product.status,
      variants: product.variants.map((variant) => ({
        variantId: variant.id,
        sku: variant.sku,
        name: variant.name,
        optionValues: { ...variant.optionValues },
        taxCategory: variant.taxCategory,
        isSellable: variant.isSellable,
        weightGrams: variant.weightGrams,
        status: variant.status,
      })),
      version: product.nextVersion,
    },
  );
  return [
    {
      eventId: event.eventId,
      eventType: event.eventType,
      eventVersion: event.eventVersion,
      aggregateType: 'Product',
      aggregateId: product.id,
      payload: event.payload,
      occurredAt,
    },
  ];
}

export function priceOutbox(price: VariantPrice, ids: IdGenerator): OutboxMessage[] {
  const change = price.pendingChange;
  if (change === null) return [];
  const { taxCategory, priceListCode, currency } = price.snapshot();
  const event = createIntegrationEvent(
    priceChangedV1,
    { eventId: ids.next(), occurredAt: change.at },
    {
      variantId: price.variantId,
      priceListCode,
      currency,
      priceCents: change.priceCents,
      compareAtPriceCents: change.compareAtPriceCents,
      minimumPriceCents: change.minimumPriceCents,
      taxCategory,
      validFrom: change.at.toISOString(),
      validTo: null,
      version: price.nextVersion,
    },
  );
  return [
    {
      eventId: event.eventId,
      eventType: event.eventType,
      eventVersion: event.eventVersion,
      aggregateType: 'Variant',
      aggregateId: price.variantId,
      payload: event.payload,
      occurredAt: change.at,
    },
  ];
}

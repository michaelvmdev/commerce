import { z } from 'zod';
import { centsSchema, currencySchema, defineEvent, itemStatusSchema, taxCategorySchema } from './envelope';

// ─── ERP → e-commerce: catálogo (fase 1) ────────────────────────────────────

const productVariantSchema = z.object({
  variantId: z.uuid(),
  sku: z.string().min(1).max(60),
  name: z.string().min(1).max(200),
  optionValues: z.record(z.string(), z.string()),
  taxCategory: taxCategorySchema,
  isSellable: z.boolean(),
  weightGrams: z.int().positive().nullable(),
  status: itemStatusSchema,
});

const productPayloadSchema = z.object({
  productId: z.uuid(),
  name: z.string().min(1).max(200),
  kind: z.enum(['simple', 'variant', 'bundle', 'digital', 'service', 'gift_card', 'gift_only']),
  status: itemStatusSchema,
  variants: z.array(productVariantSchema).min(1),
  /** Versión del agregado en el ERP: el e-commerce ignora eventos con versión menor. */
  version: z.int().nonnegative(),
});

/** El e-commerce crea la ficha en `draft` (doc 17 §3.5). */
export const productCreatedV1 = defineEvent('ProductCreated', 1, 'erp', productPayloadSchema);
export const productUpdatedV1 = defineEvent('ProductUpdated', 1, 'erp', productPayloadSchema);

export const priceChangedV1 = defineEvent(
  'PriceChanged',
  1,
  'erp',
  z.object({
    variantId: z.uuid(),
    priceListCode: z.string().min(1).max(40),
    currency: currencySchema,
    /** Precio con IGV incluido. */
    priceCents: centsSchema,
    compareAtPriceCents: centsSchema.nullable(),
    minimumPriceCents: centsSchema.nullable(),
    taxCategory: taxCategorySchema,
    validFrom: z.iso.datetime({ offset: true }).nullable(),
    validTo: z.iso.datetime({ offset: true }).nullable(),
    version: z.int().nonnegative(),
  }),
);

// ─── ERP → e-commerce: inventario (fase 3) ──────────────────────────────────

export const stockUpdatedV1 = defineEvent(
  'StockUpdated',
  1,
  'erp',
  z.object({
    items: z
      .array(
        z.object({
          variantId: z.uuid(),
          /** Unidades disponibles para vender online (ya descontados colchones y reservas). */
          onlineAvailable: z.int().nonnegative(),
          status: z.enum(['in_stock', 'low_stock', 'out_of_stock', 'preorder', 'backorder']),
          version: z.int().nonnegative(),
        }),
      )
      .min(1),
  }),
);

// ─── ERP → e-commerce: configuración (fase 0) ───────────────────────────────

export const settingsChangedV1 = defineEvent(
  'SettingsChanged',
  1,
  'erp',
  z.object({
    changes: z
      .array(
        z.object({
          kind: z.enum(['tax_parameter', 'business_policy']),
          key: z.string().min(1).max(60),
          value: z.json(),
          validFrom: z.iso.date(),
          validTo: z.iso.date().nullable(),
        }),
      )
      .min(1),
  }),
);

/** Registro de eventos conocidos: "Tipo@versión" → esquema. */
export const integrationEventSchemas = {
  'ProductCreated@1': productCreatedV1,
  'ProductUpdated@1': productUpdatedV1,
  'PriceChanged@1': priceChangedV1,
  'StockUpdated@1': stockUpdatedV1,
  'SettingsChanged@1': settingsChangedV1,
} as const;

export type IntegrationEventKey = keyof typeof integrationEventSchemas;
export type IntegrationEvent = z.infer<(typeof integrationEventSchemas)[IntegrationEventKey]>;
export type ProductCreatedV1 = z.infer<typeof productCreatedV1>;
export type ProductUpdatedV1 = z.infer<typeof productUpdatedV1>;
export type PriceChangedV1 = z.infer<typeof priceChangedV1>;
export type StockUpdatedV1 = z.infer<typeof stockUpdatedV1>;
export type SettingsChangedV1 = z.infer<typeof settingsChangedV1>;

import { z } from 'zod';
import { approvalConditionsSchema, approvalDocumentTypeSchema } from './approvals';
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

// ─── e-commerce → ERP: Libro de Reclamaciones (fase 2) ───────────────────────

/**
 * Hoja del Libro de Reclamaciones registrada en la tienda (doc 06 §6), completa y con su
 * correlativo. El ERP la usará para su gestión interna (`complaint_cases`).
 */
export const complaintFiledV1 = defineEvent(
  'ComplaintFiled',
  1,
  'ecommerce',
  z.object({
    complaintId: z.uuid(),
    /** Correlativo sin huecos por año: «2026-000123». */
    code: z.string().regex(/^\d{4}-\d{6}$/),
    /** claim = reclamo (producto o servicio); grievance = queja (atención). */
    kind: z.enum(['claim', 'grievance']),
    consumer: z.object({
      name: z.string().min(1).max(200),
      documentType: z.enum(['dni', 'ce', 'ruc', 'passport']),
      documentNumber: z.string().min(1).max(20),
      address: z.string().min(1).max(250),
      phone: z.string().min(1).max(20).nullable(),
      email: z.email().max(254),
      isMinor: z.boolean(),
      guardianName: z.string().min(1).max(200).nullable(),
    }),
    good: z.object({
      type: z.enum(['product', 'service']),
      description: z.string().min(1).max(500),
      amountClaimedCents: centsSchema.nullable(),
      orderNumber: z.string().min(1).max(30).nullable(),
      orderId: z.uuid().nullable(),
    }),
    detail: z.string().min(1),
    consumerRequest: z.string().min(1),
    responseChannel: z.enum(['email', 'address']),
    filedAt: z.iso.datetime({ offset: true }),
    /** Vence a los 15 días hábiles (fecha de Lima). */
    dueOn: z.iso.date(),
  }),
);

// ─── e-commerce → ERP: pedidos (fase 3) ─────────────────────────────────────

const orderNumberSchema = z.int().positive();

/**
 * El pedido quedó pagado (cobro aprobado por Culqi). Lleva todo lo que el ERP necesita para el
 * pedido de venta (doc 15 §1): el ERP confirma la reserva de stock, crea el pedido de venta con su
 * cliente, lo asigna a un almacén y, con `billing`/`receivables`, emitirá el comprobante y la
 * cuenta por cobrar a Culqi. No hay `OrderPlaced`: la reserva es síncrona (doc 17 §3.4).
 */
export const orderPaidV1 = defineEvent(
  'OrderPaid',
  1,
  'ecommerce',
  z.object({
    orderId: z.uuid(),
    orderNumber: orderNumberSchema,
    placedAt: z.iso.datetime({ offset: true }),
    paidAt: z.iso.datetime({ offset: true }),
    currency: currencySchema,
    /** Quién compró (la cuenta es del e-commerce; el ERP guarda lo necesario para facturar). */
    customer: z.object({
      ecommerceCustomerId: z.uuid().nullable(),
      name: z.string().min(1).max(200),
      email: z.email().max(254),
      phone: z.string().min(1).max(20),
    }),
    /** Datos del comprobante que pidió el cliente (boleta con DNI/CE/pasaporte o factura con RUC). */
    invoice: z.object({
      kind: z.enum(['boleta', 'factura']),
      documentType: z.enum(['dni', 'ce', 'ruc', 'passport']),
      documentNumber: z.string().min(1).max(20),
      name: z.string().min(1).max(200),
      fiscalAddress: z.string().min(1).max(250).nullable(),
    }),
    shipTo: z.object({
      recipientName: z.string().min(1).max(200),
      phone: z.string().min(1).max(20),
      ubigeoCode: z.string().regex(/^\d{6}$/),
      department: z.string().min(1).max(60),
      province: z.string().min(1).max(60),
      district: z.string().min(1).max(60),
      addressLine1: z.string().min(1).max(250),
      addressLine2: z.string().min(1).max(250).nullable(),
      reference: z.string().min(1).max(250).nullable(),
    }),
    shipping: z.object({
      methodCode: z.string().min(1).max(40),
      methodName: z.string().min(1).max(120),
      priceCents: centsSchema,
      discountCents: centsSchema,
      estimatedFrom: z.iso.date().nullable(),
      estimatedTo: z.iso.date().nullable(),
    }),
    /** Montos con IGV incluido (céntimos); `taxCents` es el IGV contenido en el total. */
    totals: z.object({
      itemsSubtotalCents: centsSchema,
      itemsDiscountCents: centsSchema,
      orderDiscountCents: centsSchema,
      shippingCents: centsSchema,
      shippingDiscountCents: centsSchema,
      taxCents: centsSchema,
      totalCents: centsSchema,
    }),
    payment: z.object({
      paymentId: z.uuid(),
      provider: z.literal('culqi'),
      method: z.enum(['card', 'yape', 'other']),
      chargeId: z.string().min(1).max(80),
      amountCents: centsSchema,
      cardBrand: z.string().min(1).max(40).nullable(),
      cardLast4: z
        .string()
        .regex(/^\d{4}$/)
        .nullable(),
      installments: z.int().positive().nullable(),
      /** Comisión de Culqi si el cargo la informó (base de la cuenta por cobrar). */
      feeCents: centsSchema.nullable(),
    }),
    /** Líneas con el precio efectivo: los descuentos del pedido ya vienen prorrateados (doc 03 §7). */
    lines: z
      .array(
        z.object({
          orderLineId: z.uuid(),
          variantId: z.uuid().nullable(),
          sku: z.string().min(1).max(60),
          description: z.string().min(1).max(250),
          quantity: z.int().positive(),
          /** Precio unitario de lista con IGV. */
          unitPriceCents: centsSchema,
          discountCents: centsSchema,
          /** Total efectivo de la línea con IGV (cantidad × precio − descuentos). */
          totalCents: centsSchema,
          taxCategory: taxCategorySchema,
          taxCents: centsSchema,
          isGift: z.boolean(),
          /** Valor referencial de un regalo (para el comprobante). */
          referenceUnitPriceCents: centsSchema.nullable(),
        }),
      )
      .min(1),
  }),
);

/** El pedido se canceló (impago, vencido o devuelto por completo antes de preparar). */
export const orderCancelledV1 = defineEvent(
  'OrderCancelled',
  1,
  'ecommerce',
  z.object({
    orderId: z.uuid(),
    orderNumber: orderNumberSchema,
    reason: z.string().min(1).max(250),
    cancelledBy: z.enum(['customer', 'staff', 'system']),
    cancelledAt: z.iso.datetime({ offset: true }),
    /** true si hubo cobro (ya devuelto por completo). */
    wasPaid: z.boolean(),
  }),
);

// ─── ERP → e-commerce: comprobantes (fase 3) ────────────────────────────────

const billingDocTypeSchema = z.enum(['boleta', 'factura', 'nota_credito', 'nota_debito']);
const invoiceSeriesSchema = z.string().regex(/^[A-Z0-9]{4}$/);

/**
 * Comprobante electrónico del pedido válido ante SUNAT (aceptado, con o sin observaciones): la
 * boleta o factura al pagarse, o la nota de crédito que la anula o devuelve (doc 15 §14). El
 * e-commerce lo proyecta en el pedido y se lo envía al cliente. Los enlaces son del PSE.
 */
export const invoiceIssuedV1 = defineEvent(
  'InvoiceIssued',
  1,
  'erp',
  z.object({
    invoiceId: z.uuid(),
    orderId: z.uuid(),
    docType: billingDocTypeSchema,
    series: invoiceSeriesSchema,
    number: z.int().positive(),
    issueDate: z.iso.date(),
    issuedAt: z.iso.datetime({ offset: true }),
    currency: currencySchema,
    totalCents: centsSchema,
    taxCents: centsSchema,
    sunatStatus: z.enum(['accepted', 'observed']),
    pdfUrl: z.url().nullable(),
    xmlUrl: z.url().nullable(),
    /** Comprobante que modifica una nota. */
    reference: z
      .object({
        invoiceId: z.uuid(),
        docType: billingDocTypeSchema,
        series: invoiceSeriesSchema,
        number: z.int().positive(),
      })
      .nullable(),
    /** Motivo de la nota. */
    reason: z.string().min(1).max(250).nullable(),
  }),
);

// ─── Aprobaciones (fase 2): e-commerce ⇄ ERP (doc 17 §3.7) ──────────────────

const staffRefSchema = z.object({ userId: z.uuid(), name: z.string().min(1).max(160) });
const approvalDocumentIdSchema = z.string().min(1).max(80);

/**
 * El e-commerce pide aprobar un documento suyo (una promoción con descuento alto). El ERP crea la
 * solicitud con ese mismo `requestId`, elige la política y responde con `ApprovalDecided`.
 */
export const approvalRequestedV1 = defineEvent(
  'ApprovalRequested',
  1,
  'ecommerce',
  z.object({
    requestId: z.uuid(),
    documentType: approvalDocumentTypeSchema,
    documentId: approvalDocumentIdSchema,
    documentVersion: z.int().nonnegative(),
    requestedBy: staffRefSchema,
    title: z.string().min(1).max(200),
    /** Lo que ve quien aprueba: pares etiqueta/valor ya formateados. */
    summary: z.array(z.object({ label: z.string().min(1).max(80), value: z.string().max(500) })).max(40),
    facts: z.object({
      amountCents: centsSchema.nullable(),
      currency: currencySchema.nullable(),
      discountPercent: z.number().min(0).max(100).nullable(),
    }),
    requestedAt: z.iso.datetime({ offset: true }),
  }),
);

/** El e-commerce retira una solicitud pendiente (p. ej. volvió la promoción a borrador). */
export const approvalWithdrawnV1 = defineEvent(
  'ApprovalWithdrawn',
  1,
  'ecommerce',
  z.object({
    requestId: z.uuid(),
    documentType: approvalDocumentTypeSchema,
    documentId: approvalDocumentIdSchema,
    withdrawnBy: staffRefSchema,
    reason: z.string().min(1).max(500).nullable(),
    withdrawnAt: z.iso.datetime({ offset: true }),
  }),
);

/**
 * Resultado de una solicitud del e-commerce. `automatic` = ninguna política la exigía al llegar
 * al ERP (se aprueba sola). `cancelled` = se retiró.
 */
export const approvalDecidedV1 = defineEvent(
  'ApprovalDecided',
  1,
  'erp',
  z.object({
    requestId: z.uuid(),
    documentType: approvalDocumentTypeSchema,
    documentId: approvalDocumentIdSchema,
    documentVersion: z.int().nonnegative().nullable(),
    outcome: z.enum(['approved', 'rejected', 'cancelled']),
    automatic: z.boolean(),
    decidedBy: staffRefSchema.nullable(),
    comment: z.string().max(1000).nullable(),
    decidedAt: z.iso.datetime({ offset: true }),
  }),
);

/**
 * Foto completa de las políticas vigentes o futuras de un tipo de documento del e-commerce. El
 * consumidor descarta fotos con `version` menor o igual a la que ya tiene.
 */
export const approvalPoliciesChangedV1 = defineEvent(
  'ApprovalPoliciesChanged',
  1,
  'erp',
  z.object({
    documentType: approvalDocumentTypeSchema,
    policies: z
      .array(
        z.object({
          policyId: z.uuid(),
          name: z.string().min(1).max(160),
          conditions: approvalConditionsSchema,
          priority: z.int(),
          validFrom: z.iso.date().nullable(),
          validTo: z.iso.date().nullable(),
        }),
      )
      .max(50),
    /** Milisegundos desde epoch del cambio que originó la foto. */
    version: z.int().nonnegative(),
  }),
);

/** Registro de eventos conocidos: "Tipo@versión" → esquema. */
export const integrationEventSchemas = {
  'ProductCreated@1': productCreatedV1,
  'ProductUpdated@1': productUpdatedV1,
  'PriceChanged@1': priceChangedV1,
  'StockUpdated@1': stockUpdatedV1,
  'SettingsChanged@1': settingsChangedV1,
  'ComplaintFiled@1': complaintFiledV1,
  'OrderPaid@1': orderPaidV1,
  'OrderCancelled@1': orderCancelledV1,
  'InvoiceIssued@1': invoiceIssuedV1,
  'ApprovalRequested@1': approvalRequestedV1,
  'ApprovalWithdrawn@1': approvalWithdrawnV1,
  'ApprovalDecided@1': approvalDecidedV1,
  'ApprovalPoliciesChanged@1': approvalPoliciesChangedV1,
} as const;

export type IntegrationEventKey = keyof typeof integrationEventSchemas;
export type IntegrationEvent = z.infer<(typeof integrationEventSchemas)[IntegrationEventKey]>;
export type ProductCreatedV1 = z.infer<typeof productCreatedV1>;
export type ProductUpdatedV1 = z.infer<typeof productUpdatedV1>;
export type PriceChangedV1 = z.infer<typeof priceChangedV1>;
export type StockUpdatedV1 = z.infer<typeof stockUpdatedV1>;
export type SettingsChangedV1 = z.infer<typeof settingsChangedV1>;
export type ComplaintFiledV1 = z.infer<typeof complaintFiledV1>;
export type OrderPaidV1 = z.infer<typeof orderPaidV1>;
export type OrderCancelledV1 = z.infer<typeof orderCancelledV1>;
export type InvoiceIssuedV1 = z.infer<typeof invoiceIssuedV1>;
export type ApprovalRequestedV1 = z.infer<typeof approvalRequestedV1>;
export type ApprovalWithdrawnV1 = z.infer<typeof approvalWithdrawnV1>;
export type ApprovalDecidedV1 = z.infer<typeof approvalDecidedV1>;
export type ApprovalPoliciesChangedV1 = z.infer<typeof approvalPoliciesChangedV1>;

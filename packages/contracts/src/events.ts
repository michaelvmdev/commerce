import { z } from 'zod';
import { approvalConditionsSchema, approvalDocumentTypeSchema } from './approvals';
import { centsSchema, currencySchema, defineEvent, itemStatusSchema, taxCategorySchema } from './envelope';
import { staffAlertSchema } from './staff-alerts';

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

/**
 * Parámetros y políticas del ERP que la tienda necesita (doc 17 §3.6). El ERP publica
 * `SettingsChanged` solo con estas claves; la tienda guarda la copia en `synced_parameters`.
 */
export const ECOMMERCE_SETTING_KEYS = [
  'igv_rate',
  'return_window_days',
  'pending_payment_expiry_minutes',
  // Atención al cliente (doc 21 §5): horario de Lima y plazos del SLA por prioridad.
  'support_business_hours',
  'support_sla_targets',
] as const;
export type EcommerceSettingKey = (typeof ECOMMERCE_SETTING_KEYS)[number];

export function isEcommerceSettingKey(key: string): key is EcommerceSettingKey {
  return (ECOMMERCE_SETTING_KEYS as readonly string[]).includes(key);
}

/**
 * Cambio de parámetros con vigencia. Por cada clave trae la **foto completa** de sus versiones
 * vigentes y futuras (`validTo` nulo o desde hoy; ambas fechas inclusivas, en fecha de Lima): la
 * tienda reemplaza todas las versiones de esa clave si el evento es más nuevo (`occurredAt`) que
 * lo que tiene. Los decimales exactos (p. ej. `igv_rate`) van como texto (`"0.18"`).
 */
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

/**
 * Datos de la empresa (emisor de los comprobantes; una sola, un RUC). La tienda los muestra como
 * su identidad legal (Código del Consumidor) y deja de editarlos a mano. `version` = epoch ms del
 * cambio: una foto con `version` menor o igual a la guardada se descarta.
 */
export const companyProfileChangedV1 = defineEvent(
  'CompanyProfileChanged',
  1,
  'erp',
  z.object({
    ruc: z.string().regex(/^\d{11}$/),
    legalName: z.string().min(1).max(200),
    tradeName: z.string().max(200).nullable(),
    fiscalAddress: z.string().min(1).max(250),
    email: z.email().nullable(),
    phone: z.string().max(20).nullable(),
    website: z.string().max(500).nullable(),
    version: z.int().positive(),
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

/**
 * La hoja cambió de estado en la tienda (en revisión, respondida o cerrada). La tienda es dueña
 * de la hoja y de la respuesta (correos, inmutabilidad); el ERP la proyecta en su gestión
 * interna (`complaint_cases`: responsable, acciones, semáforo). Foto completa: el consumidor
 * descarta las versiones atrasadas (`version` es la de la hoja en la tienda).
 */
export const complaintUpdatedV1 = defineEvent(
  'ComplaintUpdated',
  1,
  'ecommerce',
  z.object({
    complaintId: z.uuid(),
    code: z.string().regex(/^\d{4}-\d{6}$/),
    status: z.enum(['filed', 'in_review', 'answered', 'closed']),
    response: z.string().min(1).max(10_000).nullable(),
    respondedAt: z.iso.datetime({ offset: true }).nullable(),
    closedAt: z.iso.datetime({ offset: true }).nullable(),
    version: z.int().positive(),
  }),
);

// ─── e-commerce → ERP: datos personales (Ley 29733) ──────────────────────────

/**
 * Se atendió una solicitud de **cancelación** (derechos ARCO, doc 08 §2.2): la tienda anonimizó
 * la cuenta y sus pedidos. El ERP conserva lo fiscal (documento y nombre de los comprobantes) y
 * anonimiza lo demás de esos pedidos (contacto, dirección de entrega, quién recibió). `orderIds`
 * son los pedidos que **llegaron a pagarse** (los únicos que conoce el ERP); sin cuenta
 * (`customerId` null) son pedidos de invitado con el mismo correo.
 */
export const customerAnonymizedV1 = defineEvent(
  'CustomerAnonymized',
  1,
  'ecommerce',
  z.object({
    requestId: z.uuid(),
    customerId: z.uuid().nullable(),
    orderIds: z.array(z.uuid()).max(10_000),
    anonymizedAt: z.iso.datetime({ offset: true }),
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

// ─── ERP → e-commerce: despachos (fase 3) ────────────────────────────────

/**
 * Foto completa de un despacho del pedido (doc 05 §5–6.5). Ambos eventos traen la misma foto para
 * tolerar el desorden: el e-commerce guarda la de mayor `version` y deriva de todos los despachos
 * el estado de preparación del pedido. `items` usa los ids de línea del pedido del e-commerce.
 */
const shipmentPayloadSchema = z.object({
  shipmentId: z.uuid(),
  orderId: z.uuid(),
  /** `WEB-10004-1`. */
  shipmentNumber: z.string().min(1).max(30),
  status: z.enum(['dispatched', 'delivered']),
  carrier: z.object({ code: z.string().min(1).max(40), name: z.string().min(1).max(120) }).nullable(),
  trackingNumber: z.string().min(1).max(80).nullable(),
  trackingUrl: z.url().nullable(),
  dispatchedAt: z.iso.datetime({ offset: true }),
  deliveredAt: z.iso.datetime({ offset: true }).nullable(),
  /** Quién recibió (prueba de entrega), si se registró. */
  receivedBy: z.string().min(1).max(120).nullable(),
  estimatedFrom: z.iso.date().nullable(),
  estimatedTo: z.iso.date().nullable(),
  items: z
    .array(z.object({ orderLineId: z.uuid(), sku: z.string().min(1).max(64), quantity: z.int().positive() }))
    .min(1),
  /** Versión del despacho en el ERP: el consumidor descarta las menores o iguales. */
  version: z.int().nonnegative(),
});

/** El despacho salió del almacén (salida por venta contabilizada). */
export const shipmentDispatchedV1 = defineEvent(
  'ShipmentDispatched',
  1,
  'erp',
  shipmentPayloadSchema.extend({ status: z.literal('dispatched'), deliveredAt: z.null() }),
);

/** El despacho llegó al cliente. */
export const shipmentDeliveredV1 = defineEvent(
  'ShipmentDelivered',
  1,
  'erp',
  shipmentPayloadSchema.extend({
    status: z.literal('delivered'),
    deliveredAt: z.iso.datetime({ offset: true }),
  }),
);

// ─── Devoluciones (fase 3): e-commerce ⇄ ERP (doc 06 §3) ────────────────────

const returnNumberSchema = z.int().positive();
const returnReasonSchema = z.object({
  code: z.string().min(1).max(40),
  name: z.string().min(1).max(120),
  /** La tienda paga el retorno (defecto, error, daño, demora): también devuelve el envío. */
  storePaysShipping: z.boolean(),
  /** Lo esperable es que vuelva a la venta (talla, cambio de opinión…). */
  restockable: z.boolean(),
  isDefect: z.boolean(),
});

/**
 * La tienda aprobó una devolución (doc 06 §3.1): el ERP abre la recepción `awaiting` en el almacén
 * del que salió la mercadería y espera los productos. Montos con IGV; `items` usa los ids de línea
 * del pedido del e-commerce (una vez cada uno).
 */
export const returnRequestedV1 = defineEvent(
  'ReturnRequested',
  1,
  'ecommerce',
  z.object({
    returnId: z.uuid(),
    returnNumber: returnNumberSchema,
    orderId: z.uuid(),
    orderNumber: orderNumberSchema,
    reason: returnReasonSchema,
    comment: z.string().min(1).max(1000).nullable(),
    customer: z.object({ name: z.string().min(1).max(200), email: z.email().max(254) }),
    items: z
      .array(
        z.object({
          orderLineId: z.uuid(),
          sku: z.string().min(1).max(64),
          quantity: z.int().positive(),
          /** Lo que se reembolsaría por estas unidades (precio efectivo prorrateado). */
          refundCents: centsSchema,
        }),
      )
      .min(1),
    /** Envío que se devuelve si se acepta algo (solo cuando la tienda paga el retorno). */
    shippingRefundCents: centsSchema,
    approvedAt: z.iso.datetime({ offset: true }),
  }),
);

/**
 * El almacén recibió e inspeccionó la devolución (doc 06 §3.1 paso 4). Por cada línea, si se
 * acepta (entra al stock según su destino y se reembolsa) o no (se le devuelve al cliente). El
 * e-commerce calcula el monto con sus propios importes y ejecuta el reembolso.
 */
export const returnInspectedV1 = defineEvent(
  'ReturnInspected',
  1,
  'erp',
  z.object({
    returnId: z.uuid(),
    orderId: z.uuid(),
    /** Recepción en el ERP (`DEV-…`). */
    receiptNumber: z.string().min(1).max(30),
    receivedAt: z.iso.datetime({ offset: true }),
    inspectedAt: z.iso.datetime({ offset: true }),
    items: z
      .array(
        z.object({
          orderLineId: z.uuid(),
          quantity: z.int().positive(),
          condition: z.enum(['resellable', 'damaged', 'defective']),
          accepted: z.boolean(),
          notes: z.string().min(1).max(500).nullable(),
        }),
      )
      .min(1),
  }),
);

/**
 * Culqi confirmó un reembolso al cliente. `receivables` del ERP baja lo que Culqi nos debe por el
 * cargo. Si viene de una devolución (`returnId`), `billing` emite la nota de crédito por ítem con
 * las unidades aceptadas, su total e IGV (los que se cobraron) y el envío si se devolvió. Sin
 * devolución (reembolso manual o cancelación), `returnId` es null, sin ítems ni envío, y `billing`
 * emite una nota por el monto, salvo que el reembolso cancele el pedido (`cancelsOrder`): esa nota
 * la emite `OrderCancelled` (la anulación por el total).
 */
export const refundCompletedV1 = defineEvent(
  'RefundCompleted',
  1,
  'ecommerce',
  z.object({
    refundId: z.uuid(),
    returnId: z.uuid().nullable(),
    orderId: z.uuid(),
    orderNumber: orderNumberSchema,
    amountCents: centsSchema.refine((cents) => cents > 0, 'El reembolso debe ser mayor que cero'),
    refundedAt: z.iso.datetime({ offset: true }),
    items: z.array(
      z.object({
        orderLineId: z.uuid(),
        quantity: z.int().positive(),
        totalCents: centsSchema,
        taxCents: centsSchema,
      }),
    ),
    shipping: z.object({ totalCents: centsSchema, taxCents: centsSchema }).nullable(),
    /** El reembolso cancela el pedido (devolución total antes de preparar). Ausente = false. */
    cancelsOrder: z.boolean().default(false),
  }),
);

// ─── e-commerce → ERP: contracargos (fase 3, doc 04 §5.1 y doc 15 §8.3) ─────

const disputeOutcomeSchema = z.enum(['won', 'lost']);

/**
 * El banco del cliente objetó un cargo (contracargo) y la pasarela retiene el monto. El ERP lo
 * acredita en la cuenta por cobrar del cargo: la liquidación que lo descuente cruza con él.
 * `disputeId` es el id del contracargo en la tienda (único).
 */
export const chargeDisputedV1 = defineEvent(
  'ChargeDisputed',
  1,
  'ecommerce',
  z.object({
    disputeId: z.uuid(),
    orderId: z.uuid(),
    orderNumber: orderNumberSchema,
    paymentId: z.uuid(),
    provider: z.literal('culqi'),
    chargeId: z.string().min(1).max(80),
    providerDisputeId: z.string().min(1).max(80).nullable(),
    amountCents: centsSchema.refine((cents) => cents > 0, 'El contracargo debe ser mayor que cero'),
    currency: z.literal('PEN'),
    reason: z.string().min(1).max(250).nullable(),
    openedAt: z.iso.datetime({ offset: true }),
  }),
);

/**
 * Se resolvió el contracargo: `won` = el banco falló a favor de la tienda y la pasarela devuelve
 * el monto (el ERP revierte lo acreditado); `lost` = el dinero se pierde (queda acreditado).
 */
export const disputeResolvedV1 = defineEvent(
  'DisputeResolved',
  1,
  'ecommerce',
  z.object({
    disputeId: z.uuid(),
    orderId: z.uuid(),
    orderNumber: orderNumberSchema,
    provider: z.literal('culqi'),
    chargeId: z.string().min(1).max(80),
    amountCents: centsSchema.refine((cents) => cents > 0, 'El contracargo debe ser mayor que cero'),
    outcome: disputeOutcomeSchema,
    resolvedAt: z.iso.datetime({ offset: true }),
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

// ─── e-commerce → ERP: avisos al personal (ADR 0005) ─────────────────────────

/**
 * Foto diaria de los avisos de la tienda (todos, sin filtrar por persona): el ERP la guarda y la
 * suma al resumen por correo de cada usuario según los permisos `ecommerce:` de sus roles. El
 * consumidor descarta fotos con `version` menor o igual a la que ya tiene.
 */
export const staffAlertsReportedV1 = defineEvent(
  'StaffAlertsReported',
  1,
  'ecommerce',
  z.object({
    reportedAt: z.iso.datetime({ offset: true }),
    alerts: z
      .array(staffAlertSchema.extend({ system: z.literal('ecommerce') }))
      .max(100)
      .refine((alerts) => alerts.every((alert) => alert.permission.startsWith('ecommerce:')), {
        message: 'Los avisos de la tienda se atienden con permisos ecommerce:',
      }),
    /** Milisegundos desde epoch de `reportedAt`. */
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
  'CompanyProfileChanged@1': companyProfileChangedV1,
  'ComplaintFiled@1': complaintFiledV1,
  'ComplaintUpdated@1': complaintUpdatedV1,
  'CustomerAnonymized@1': customerAnonymizedV1,
  'OrderPaid@1': orderPaidV1,
  'OrderCancelled@1': orderCancelledV1,
  'InvoiceIssued@1': invoiceIssuedV1,
  'ShipmentDispatched@1': shipmentDispatchedV1,
  'ShipmentDelivered@1': shipmentDeliveredV1,
  'ReturnRequested@1': returnRequestedV1,
  'ReturnInspected@1': returnInspectedV1,
  'RefundCompleted@1': refundCompletedV1,
  'ChargeDisputed@1': chargeDisputedV1,
  'DisputeResolved@1': disputeResolvedV1,
  'ApprovalRequested@1': approvalRequestedV1,
  'ApprovalWithdrawn@1': approvalWithdrawnV1,
  'ApprovalDecided@1': approvalDecidedV1,
  'ApprovalPoliciesChanged@1': approvalPoliciesChangedV1,
  'StaffAlertsReported@1': staffAlertsReportedV1,
} as const;

export type IntegrationEventKey = keyof typeof integrationEventSchemas;
export type IntegrationEvent = z.infer<(typeof integrationEventSchemas)[IntegrationEventKey]>;
export type ProductCreatedV1 = z.infer<typeof productCreatedV1>;
export type ProductUpdatedV1 = z.infer<typeof productUpdatedV1>;
export type PriceChangedV1 = z.infer<typeof priceChangedV1>;
export type StockUpdatedV1 = z.infer<typeof stockUpdatedV1>;
export type SettingsChangedV1 = z.infer<typeof settingsChangedV1>;
export type ComplaintFiledV1 = z.infer<typeof complaintFiledV1>;
export type ComplaintUpdatedV1 = z.infer<typeof complaintUpdatedV1>;
export type CustomerAnonymizedV1 = z.infer<typeof customerAnonymizedV1>;
export type OrderPaidV1 = z.infer<typeof orderPaidV1>;
export type OrderCancelledV1 = z.infer<typeof orderCancelledV1>;
export type InvoiceIssuedV1 = z.infer<typeof invoiceIssuedV1>;
export type ShipmentDispatchedV1 = z.infer<typeof shipmentDispatchedV1>;
export type ShipmentDeliveredV1 = z.infer<typeof shipmentDeliveredV1>;
export type ReturnRequestedV1 = z.infer<typeof returnRequestedV1>;
export type ReturnInspectedV1 = z.infer<typeof returnInspectedV1>;
export type RefundCompletedV1 = z.infer<typeof refundCompletedV1>;
export type ChargeDisputedV1 = z.infer<typeof chargeDisputedV1>;
export type DisputeResolvedV1 = z.infer<typeof disputeResolvedV1>;
export type ApprovalRequestedV1 = z.infer<typeof approvalRequestedV1>;
export type ApprovalWithdrawnV1 = z.infer<typeof approvalWithdrawnV1>;
export type ApprovalDecidedV1 = z.infer<typeof approvalDecidedV1>;
export type ApprovalPoliciesChangedV1 = z.infer<typeof approvalPoliciesChangedV1>;
export type StaffAlertsReportedV1 = z.infer<typeof staffAlertsReportedV1>;

import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import { type LabelMap, optionsOf } from '@/lib/labels';

export interface MarketplaceAccount {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly provider: string;
  readonly hasAdapter: boolean;
  readonly isActive: boolean;
  readonly stockBufferUnits: number;
  readonly priceList: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly settlementDays: number;
  readonly lastOrderSyncAt: string | null;
  readonly lastOfferSyncAt: string | null;
  readonly listings: { readonly total: number; readonly failed: number; readonly paused: number };
  readonly orders: { readonly failed: number; readonly toReport: number };
  readonly version: number;
}

export interface Listing {
  readonly id: string;
  readonly accountId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly variantName: string;
  readonly externalSku: string;
  readonly externalListingId: string | null;
  readonly status: 'active' | 'paused';
  readonly publishedStock: number | null;
  readonly publishedPriceCents: number | null;
  readonly publishedAt: string | null;
  readonly syncStatus: string;
  readonly syncAttempts: number;
  readonly nextSyncAt: string;
  readonly lastError: string | null;
  readonly version: number;
}

export interface MarketplaceOrderRow {
  readonly id: string;
  readonly account: { readonly id: string; readonly code: string };
  readonly externalOrderId: string;
  readonly source: 'adapter' | 'manual';
  readonly status: string;
  readonly placedAt: string;
  readonly totalCents: number;
  readonly buyerName: string | null;
  readonly salesOrder: { readonly id: string; readonly number: string; readonly status: string } | null;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly shipmentReportedAt: string | null;
  readonly createdAt: string;
}

export interface MarketplaceOrder extends MarketplaceOrderRow {
  readonly payload: unknown;
  readonly nextAttemptAt: string;
  readonly cancelledAt: string | null;
  readonly cancelReason: string | null;
  readonly invoices: readonly {
    readonly id: string;
    readonly number: string;
    readonly docType: string;
    readonly status: string;
  }[];
  readonly receivable: {
    readonly id: string;
    readonly totalCents: number;
    readonly balanceCents: number;
    readonly status: string;
  } | null;
}

export const PROVIDER: LabelMap = {
  fake: ['De prueba'],
  mercadolibre: ['Mercado Libre'],
  falabella: ['Falabella'],
  ripley: ['Ripley'],
};

export const SYNC_STATUS: LabelMap = {
  pending: ['Por enviar', 'warning'],
  synced: ['Enviada', 'success'],
  failed: ['Falló', 'destructive'],
};

export const SYNC_STATUSES = ['pending', 'synced', 'failed'] as const;

export const LISTING_STATUS: LabelMap = {
  active: ['Activa', 'success'],
  paused: ['Pausada', 'outline'],
};

export const ORDER_STATUS: LabelMap = {
  received: ['Por procesar', 'warning'],
  imported: ['Importado', 'success'],
  failed: ['Falló', 'destructive'],
  cancelled: ['Cancelado', 'outline'],
};

export const ORDER_STATUSES = ['received', 'imported', 'failed', 'cancelled'] as const;

export const ORDER_SOURCE: LabelMap = {
  adapter: ['Del marketplace'],
  manual: ['A mano'],
};

export function accountFields(account?: MarketplaceAccount): FieldSpec[] {
  return [
    ...(account
      ? []
      : ([
          {
            name: 'code',
            label: 'Código',
            required: true,
            maxLength: 6,
            placeholder: 'MELI',
            help: '2 a 6 mayúsculas o dígitos; va en la referencia de cada pedido y no cambia',
          },
          {
            name: 'provider',
            label: 'Marketplace',
            kind: 'select',
            required: true,
            options: optionsOf(PROVIDER),
            help: 'Solo «De prueba» se sincroniza hoy; los demás registran sus pedidos a mano',
          },
        ] satisfies FieldSpec[])),
    {
      name: 'name',
      label: 'Nombre',
      required: true,
      minLength: 2,
      maxLength: 120,
      defaultValue: account?.name,
    },
    {
      name: 'stockBufferUnits',
      label: 'Colchón de stock (unidades)',
      kind: 'integer',
      min: 0,
      max: 1_000_000,
      defaultValue: account?.stockBufferUnits ?? 0,
      help: 'Se resta del disponible en línea de cada SKU antes de ofrecerlo',
    },
    {
      name: 'settlementDays',
      label: 'Plazo de liquidación (días)',
      kind: 'integer',
      min: 0,
      max: 120,
      defaultValue: account?.settlementDays ?? 14,
    },
    { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: account?.isActive ?? true },
  ];
}

export function listingFields(variants: readonly FieldOption[]): FieldSpec[] {
  return [
    { name: 'variantId', label: 'SKU', kind: 'select', required: true, options: variants },
    {
      name: 'externalSku',
      label: 'SKU en el marketplace',
      maxLength: 80,
      help: 'Vacío: el nuestro',
    },
    { name: 'externalListingId', label: 'Id de la publicación', maxLength: 80 },
    {
      name: 'status',
      label: 'Estado',
      kind: 'select',
      options: optionsOf(LISTING_STATUS),
      defaultValue: 'active',
    },
  ];
}

export function editListingFields(listing: Listing): FieldSpec[] {
  return [
    {
      name: 'externalSku',
      label: 'SKU en el marketplace',
      required: true,
      maxLength: 80,
      defaultValue: listing.externalSku,
    },
    {
      name: 'externalListingId',
      label: 'Id de la publicación',
      maxLength: 80,
      emptyAs: 'null',
      defaultValue: listing.externalListingId,
    },
    {
      name: 'status',
      label: 'Estado',
      kind: 'select',
      required: true,
      options: optionsOf(LISTING_STATUS),
      defaultValue: listing.status,
      help: 'Pausada ofrece 0 unidades',
    },
  ];
}

const DOCUMENT_TYPES: FieldOption[] = [
  { value: 'dni', label: 'DNI' },
  { value: 'ce', label: 'Carné de extranjería' },
  { value: 'ruc', label: 'RUC' },
  { value: 'passport', label: 'Pasaporte' },
];

/** Pedido registrado a mano (marketplaces sin adaptador): mismas reglas que el importado. */
export function manualOrderFields(externalSkus: readonly FieldOption[]): FieldSpec[] {
  return [
    {
      name: 'order.externalOrderId',
      label: 'N.º de pedido en el marketplace',
      required: true,
      maxLength: 80,
    },
    { name: 'order.placedAt', label: 'Fecha del pedido', kind: 'datetime', required: true },
    {
      name: 'order.invoiceKind',
      label: 'Comprobante',
      kind: 'select',
      options: [
        { value: 'boleta', label: 'Boleta' },
        { value: 'factura', label: 'Factura' },
      ],
      defaultValue: 'boleta',
    },
    {
      name: 'order.buyer.documentType',
      label: 'Documento del comprador',
      kind: 'select',
      required: true,
      options: DOCUMENT_TYPES,
      defaultValue: 'dni',
    },
    { name: 'order.buyer.documentNumber', label: 'Número', required: true, maxLength: 15 },
    {
      name: 'order.buyer.name',
      label: 'Nombre o razón social',
      required: true,
      minLength: 2,
      maxLength: 200,
    },
    { name: 'order.buyer.email', label: 'Correo', kind: 'email', required: true },
    { name: 'order.buyer.phone', label: 'Teléfono', maxLength: 20, emptyAs: 'omit' },
    {
      name: 'order.buyer.fiscalAddress',
      label: 'Domicilio fiscal',
      maxLength: 300,
      emptyAs: 'omit',
      help: 'Obligatorio con factura',
    },
    { name: 'order.shipTo.recipientName', label: 'Recibe', required: true, minLength: 2, maxLength: 160 },
    { name: 'order.shipTo.phone', label: 'Teléfono de entrega', required: true, minLength: 6, maxLength: 20 },
    {
      name: 'order.shipTo.ubigeoCode',
      label: 'Ubigeo',
      required: true,
      minLength: 6,
      maxLength: 6,
      placeholder: '150101',
    },
    { name: 'order.shipTo.addressLine1', label: 'Dirección', required: true, minLength: 3, maxLength: 200 },
    { name: 'order.shipTo.addressLine2', label: 'Dpto., interior', maxLength: 200, emptyAs: 'omit' },
    { name: 'order.shipTo.reference', label: 'Referencia', maxLength: 200, emptyAs: 'omit' },
    { name: 'order.shippingCents', label: 'Envío cobrado (S/)', kind: 'money', defaultValue: 0 },
    {
      name: 'order.commissionCents',
      label: 'Comisión del marketplace (S/)',
      kind: 'money',
      emptyAs: 'omit',
      help: 'Si se conoce; si no, llega con la liquidación',
    },
    {
      name: 'order.lines',
      label: 'Líneas',
      kind: 'lines',
      required: true,
      minItems: 1,
      wide: true,
      fields: [
        { name: 'externalSku', label: 'SKU', kind: 'select', required: true, options: externalSkus },
        { name: 'quantity', label: 'Cantidad', kind: 'integer', required: true, min: 1, max: 10_000 },
        { name: 'unitPriceCents', label: 'Precio unitario con IGV (S/)', kind: 'money', required: true },
        { name: 'discountCents', label: 'Descuento (S/)', kind: 'money', required: true, defaultValue: 0 },
      ],
    },
  ];
}

export function marketplacesTabs(active: 'accounts' | 'orders'): Tab[] {
  return [
    { href: '/marketplaces', label: 'Cuentas', active: active === 'accounts' },
    { href: '/marketplaces/pedidos', label: 'Pedidos', active: active === 'orders' },
  ];
}

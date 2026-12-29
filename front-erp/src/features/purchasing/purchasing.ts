import type { FieldOption, FieldSpec } from '@/components/action/fields';
import { trimDecimal } from '@/lib/format';
import type { LabelMap } from '@/lib/labels';

export const SUPPLIER_STATUS: LabelMap = {
  prospect: ['Prospecto', 'outline'],
  active: ['Activo', 'success'],
  blocked: ['Bloqueado', 'destructive'],
  inactive: ['De baja', 'outline'],
};

export const SUPPLIER_KIND: LabelMap = {
  goods: ['Bienes'],
  services: ['Servicios'],
  import: ['Importación'],
  individual: ['Persona natural'],
  non_domiciled: ['No domiciliado'],
};

export const PARTY_DOCUMENT: LabelMap = {
  ruc: ['RUC'],
  dni: ['DNI'],
  ce: ['Carné de extranjería'],
  passport: ['Pasaporte'],
  foreign_tax_id: ['ID tributario del exterior'],
};

export const BANK_ACCOUNT_KIND: LabelMap = {
  regular: ['Cuenta'],
  detraction: ['Detracciones'],
};

export const VERIFICATION_STATUS: LabelMap = {
  pending: ['Por verificar', 'warning'],
  verified: ['Verificada', 'success'],
  rejected: ['Rechazada', 'destructive'],
};

export const ORDER_STATUS: LabelMap = {
  draft: ['Borrador', 'outline'],
  pending_approval: ['Por aprobar', 'warning'],
  approved: ['Aprobada'],
  sent: ['Enviada'],
  partially_received: ['Recibida en parte', 'warning'],
  received: ['Recibida', 'success'],
  closed: ['Cerrada', 'success'],
  closed_short: ['Cerrada con faltante', 'outline'],
  cancelled: ['Anulada', 'outline'],
};

export const TAX_CATEGORY: LabelMap = {
  gravado: ['Gravado'],
  exonerado: ['Exonerado'],
  inafecto: ['Inafecto'],
};

export const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'];

/** Estados en que la OC todavía espera mercadería. */
export const RECEIVABLE_ORDER = new Set(['approved', 'sent', 'partially_received']);
/** Estados en que la OC se puede anular (nada recibido). */
export const CANCELLABLE_ORDER = new Set(['draft', 'pending_approval', 'approved', 'sent']);

export interface SupplierRow {
  readonly id: string;
  readonly documentType: string;
  readonly documentNumber: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly kind: string;
  readonly status: string;
  readonly currency: string;
  readonly paymentTermsDays: number;
  readonly pendingBankAccounts: number;
  readonly openOrders: number;
}

export interface SupplierContact {
  readonly id: string;
  readonly name: string;
  readonly role: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isPrimary: boolean;
}

export interface SupplierBankAccount {
  readonly id: string;
  readonly kind: string;
  readonly bankName: string;
  readonly currency: string;
  readonly accountNumber: string;
  readonly cci: string | null;
  readonly holderName: string;
  readonly verificationStatus: string;
  readonly verifiedAt: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
}

export interface Supplier {
  readonly id: string;
  readonly documentType: string;
  readonly documentNumber: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly kind: string;
  readonly country: string;
  readonly fiscalAddress: string | null;
  readonly ubigeoCode: string | null;
  readonly paymentTermsDays: number;
  readonly currency: string;
  readonly isPerceptionAgent: boolean;
  readonly isWithholdingAgent: boolean;
  readonly isGoodTaxpayer: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  readonly website: string | null;
  readonly notes: string | null;
  readonly status: string;
  readonly contacts: readonly SupplierContact[];
  readonly bankAccounts: readonly SupplierBankAccount[];
  readonly createdAt: string;
  readonly version: number;
}

export interface OrderRow {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly warehouse: { readonly id: string; readonly code: string; readonly name: string };
  readonly currency: string;
  readonly totalCents: number;
  readonly expectedAt: string | null;
  readonly createdAt: string;
}

export interface OrderLine {
  readonly id: string;
  readonly lineNumber: number;
  readonly variantId: string;
  readonly sku: string;
  readonly productName: string;
  readonly description: string;
  readonly purchaseUomCode: string | null;
  readonly uomFactor: number;
  readonly quantity: number;
  readonly quantityReceived: number;
  readonly quantityPending: number;
  readonly unitPrice: string;
  readonly discountPercent: string | null;
  readonly taxCategory: string;
  readonly lineTotalCents: number;
  readonly expectedAt: string | null;
}

export interface ReceiptRow {
  readonly id: string;
  readonly number: string;
  readonly purchaseOrderId: string;
  readonly purchaseOrderNumber: string;
  readonly supplierName: string;
  readonly warehouseCode: string;
  readonly supplierGuide: string | null;
  readonly unitsAccepted: number;
  readonly unitsRejected: number;
  readonly receivedAt: string;
  readonly inventoryDocumentId: string | null;
}

export interface Receipt extends ReceiptRow {
  readonly supplierId: string;
  readonly receivedBy: { readonly name: string | null };
  readonly inventoryDocumentNumber: string | null;
  readonly notes: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly lineNumber: number | null;
    readonly sku: string;
    readonly productName: string;
    readonly quantityReceived: number;
    readonly quantityAccepted: number;
    readonly quantityRejected: number;
    readonly rejectionReason: string | null;
    readonly toStatus: string | null;
    readonly unitCost: string;
  }[];
}

export interface Order {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly revision: number;
  readonly supplier: {
    readonly id: string;
    readonly legalName: string;
    readonly documentNumber: string;
    readonly status: string;
  };
  readonly warehouse: { readonly id: string; readonly code: string; readonly name: string };
  readonly currency: string;
  readonly exchangeRate: string | null;
  readonly paymentTermsDays: number;
  readonly expectedAt: string | null;
  readonly deliveryAddress: string | null;
  readonly notes: string | null;
  readonly incoterm: string | null;
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  readonly totalPenCents: number;
  readonly lines: readonly OrderLine[];
  readonly approval: {
    readonly requestId: string;
    readonly status: string;
    readonly decidedAt: string | null;
  } | null;
  readonly statusReason: string | null;
  readonly approvedAt: string | null;
  readonly sentAt: string | null;
  readonly closedAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdBy: { readonly name: string | null };
  readonly createdAt: string;
  readonly receipts: readonly ReceiptRow[];
  readonly version: number;
}

const optionsOfMap = (map: LabelMap): FieldOption[] =>
  Object.entries(map).map(([value, [label]]) => ({ value, label }));
const CURRENCIES: FieldOption[] = [
  { value: 'PEN', label: 'Soles (PEN)' },
  { value: 'USD', label: 'Dólares (USD)' },
];

/** Alta o edición del proveedor; al editar van los contactos actuales, porque el PUT los reemplaza. */
export function supplierFields(supplier?: Supplier): FieldSpec[] {
  return [
    ...(supplier
      ? []
      : ([
          {
            name: 'documentType',
            label: 'Documento',
            kind: 'select',
            required: true,
            defaultValue: 'ruc',
            options: optionsOfMap(PARTY_DOCUMENT),
          },
          { name: 'documentNumber', label: 'Número', required: true, maxLength: 20 },
        ] satisfies FieldSpec[])),
    {
      name: 'legalName',
      label: 'Razón social',
      required: true,
      maxLength: 200,
      defaultValue: supplier?.legalName,
    },
    {
      name: 'tradeName',
      label: 'Nombre comercial',
      maxLength: 200,
      emptyAs: 'null',
      defaultValue: supplier?.tradeName,
    },
    {
      name: 'kind',
      label: 'Tipo',
      kind: 'select',
      defaultValue: supplier?.kind ?? 'goods',
      options: optionsOfMap(SUPPLIER_KIND),
    },
    {
      name: 'country',
      label: 'País',
      maxLength: 2,
      placeholder: 'PE',
      help: 'Código ISO de 2 letras; distinto de PE para los del exterior.',
      defaultValue: supplier?.country ?? 'PE',
    },
    {
      name: 'fiscalAddress',
      label: 'Domicilio fiscal',
      maxLength: 250,
      emptyAs: 'null',
      defaultValue: supplier?.fiscalAddress,
    },
    {
      name: 'ubigeoCode',
      label: 'Ubigeo',
      maxLength: 6,
      emptyAs: 'null',
      defaultValue: supplier?.ubigeoCode,
    },
    {
      name: 'paymentTermsDays',
      label: 'Plazo de pago (días)',
      kind: 'integer',
      min: 0,
      max: 365,
      defaultValue: supplier?.paymentTermsDays ?? 0,
    },
    {
      name: 'currency',
      label: 'Moneda',
      kind: 'select',
      defaultValue: supplier?.currency ?? 'PEN',
      options: CURRENCIES,
    },
    {
      name: 'email',
      label: 'Correo',
      kind: 'email',
      maxLength: 254,
      emptyAs: 'null',
      defaultValue: supplier?.email,
    },
    { name: 'phone', label: 'Teléfono', maxLength: 20, emptyAs: 'null', defaultValue: supplier?.phone },
    { name: 'website', label: 'Sitio web', maxLength: 200, emptyAs: 'null', defaultValue: supplier?.website },
    {
      name: 'isGoodTaxpayer',
      label: 'Buen contribuyente',
      kind: 'checkbox',
      defaultValue: supplier?.isGoodTaxpayer ?? false,
    },
    {
      name: 'isPerceptionAgent',
      label: 'Agente de percepción',
      kind: 'checkbox',
      defaultValue: supplier?.isPerceptionAgent ?? false,
    },
    {
      name: 'isWithholdingAgent',
      label: 'Agente de retención',
      kind: 'checkbox',
      defaultValue: supplier?.isWithholdingAgent ?? false,
    },
    {
      name: 'notes',
      label: 'Notas',
      kind: 'textarea',
      maxLength: 2000,
      emptyAs: 'null',
      defaultValue: supplier?.notes,
    },
    {
      name: 'contacts',
      label: 'Contactos',
      kind: 'lines',
      wide: true,
      defaultValue: (supplier?.contacts ?? []).map((contact) => ({
        name: contact.name,
        role: contact.role,
        email: contact.email,
        phone: contact.phone,
        isPrimary: contact.isPrimary,
      })),
      fields: [
        { name: 'name', label: 'Nombre', required: true, maxLength: 160 },
        { name: 'role', label: 'Cargo', maxLength: 60 },
        { name: 'email', label: 'Correo', kind: 'email', maxLength: 254 },
        { name: 'phone', label: 'Teléfono', maxLength: 20 },
        { name: 'isPrimary', label: 'Principal', kind: 'checkbox' },
      ],
    },
  ];
}

export const BANK_ACCOUNT_FIELDS: FieldSpec[] = [
  {
    name: 'kind',
    label: 'Tipo',
    kind: 'select',
    defaultValue: 'regular',
    options: optionsOfMap(BANK_ACCOUNT_KIND),
    help: 'La de detracciones es la del Banco de la Nación, en soles.',
  },
  { name: 'bankName', label: 'Banco', required: true, maxLength: 80, placeholder: 'BCP' },
  {
    name: 'currency',
    label: 'Moneda',
    kind: 'select',
    required: true,
    defaultValue: 'PEN',
    options: CURRENCIES,
  },
  { name: 'accountNumber', label: 'Número de cuenta', required: true, maxLength: 30 },
  { name: 'cci', label: 'CCI', maxLength: 24, emptyAs: 'null', help: 'Código interbancario de 20 dígitos.' },
  { name: 'holderName', label: 'Titular', required: true, maxLength: 200 },
];

/** Orden de compra nueva o editada (borrador): cabecera y líneas con el precio sin IGV. */
export function orderFields(
  suppliers: readonly FieldOption[],
  warehouses: readonly FieldOption[],
  variants: readonly FieldOption[],
  order?: Order,
): FieldSpec[] {
  return [
    {
      name: 'supplierId',
      label: 'Proveedor',
      kind: 'select',
      required: true,
      options: suppliers,
      defaultValue: order?.supplier.id,
    },
    {
      name: 'warehouseId',
      label: 'Almacén de entrega',
      kind: 'select',
      required: true,
      options: warehouses,
      defaultValue: order?.warehouse.id,
    },
    {
      name: 'currency',
      label: 'Moneda',
      kind: 'select',
      options: CURRENCIES,
      help: 'Vacío: la del proveedor.',
      defaultValue: order?.currency,
    },
    {
      name: 'exchangeRate',
      label: 'Tipo de cambio',
      placeholder: '3.750',
      maxLength: 12,
      emptyAs: 'null',
      help: 'Solo en dólares.',
      defaultValue: order?.exchangeRate,
    },
    {
      name: 'paymentTermsDays',
      label: 'Plazo de pago (días)',
      kind: 'integer',
      min: 0,
      max: 365,
      help: 'Vacío: el del proveedor.',
      defaultValue: order?.paymentTermsDays,
    },
    {
      name: 'expectedAt',
      label: 'Entrega esperada',
      kind: 'date',
      emptyAs: 'null',
      defaultValue: order?.expectedAt,
    },
    {
      name: 'incoterm',
      label: 'Incoterm',
      kind: 'select',
      emptyAs: 'null',
      options: INCOTERMS.map((value) => ({ value, label: value })),
      help: 'Para las compras del exterior.',
      defaultValue: order?.incoterm,
    },
    {
      name: 'deliveryAddress',
      label: 'Dirección de entrega',
      emptyAs: 'null',
      defaultValue: order?.deliveryAddress,
    },
    { name: 'notes', label: 'Notas', kind: 'textarea', emptyAs: 'null', defaultValue: order?.notes },
    {
      name: 'lines',
      label: 'Líneas',
      kind: 'lines',
      required: true,
      wide: true,
      defaultValue: order?.lines.map((line) => ({
        variantId: line.variantId,
        quantity: line.quantity,
        unitPrice: trimDecimal(line.unitPrice),
        discountPercent: line.discountPercent,
        taxCategory: line.taxCategory,
        purchaseUomCode: line.purchaseUomCode,
        uomFactor: line.uomFactor,
      })),
      fields: [
        { name: 'variantId', label: 'SKU', kind: 'select', required: true, options: variants },
        { name: 'quantity', label: 'Cantidad', kind: 'integer', required: true, min: 1 },
        {
          name: 'unitPrice',
          label: 'Precio unitario sin IGV',
          required: true,
          maxLength: 20,
          placeholder: '12.50',
        },
        { name: 'discountPercent', label: 'Descuento %', maxLength: 10, emptyAs: 'null' },
        {
          name: 'taxCategory',
          label: 'IGV',
          kind: 'select',
          defaultValue: 'gravado',
          options: optionsOfMap(TAX_CATEGORY),
        },
        {
          name: 'purchaseUomCode',
          label: 'Unidad de compra',
          maxLength: 5,
          placeholder: 'CJA',
          emptyAs: 'null',
        },
        { name: 'uomFactor', label: 'Unidades por unidad de compra', kind: 'integer', min: 1 },
      ],
    },
  ];
}

/** Recepción contra la OC: una fila por línea pendiente; se quitan las que no llegaron. */
export function receiptFields(order: Order): FieldSpec[] {
  const pending = order.lines.filter((line) => line.quantityPending > 0);
  return [
    {
      name: 'supplierGuideSeries',
      label: 'Serie de la guía',
      maxLength: 4,
      placeholder: 'T001',
      emptyAs: 'null',
    },
    { name: 'supplierGuideNumber', label: 'Número de la guía', maxLength: 8, emptyAs: 'null' },
    { name: 'receivedAt', label: 'Recibido el', kind: 'datetime', help: 'Vacío: ahora.' },
    { name: 'notes', label: 'Notas', kind: 'textarea', emptyAs: 'null' },
    {
      name: 'lines',
      label: 'Lo que llegó',
      kind: 'lines',
      required: true,
      wide: true,
      help: 'En unidades de compra de la orden. Quita las líneas que no llegaron; lo rechazado no entra al stock.',
      defaultValue: pending.map((line) => ({
        orderLineId: line.id,
        quantityReceived: line.quantityPending,
        quantityRejected: 0,
        toStatus: 'available',
      })),
      fields: [
        {
          name: 'orderLineId',
          label: 'Línea',
          kind: 'select',
          required: true,
          options: pending.map((line) => ({
            value: line.id,
            label: `${line.lineNumber}. ${line.sku} (faltan ${line.quantityPending}${line.purchaseUomCode ? ` ${line.purchaseUomCode}` : ''})`,
          })),
        },
        { name: 'quantityReceived', label: 'Recibidas', kind: 'integer', required: true, min: 1 },
        { name: 'quantityRejected', label: 'Rechazadas', kind: 'integer', min: 0 },
        { name: 'rejectionReason', label: 'Motivo del rechazo', maxLength: 250, emptyAs: 'null' },
        {
          name: 'toStatus',
          label: 'Entra como',
          kind: 'select',
          options: [
            { value: 'available', label: 'Disponible' },
            { value: 'quarantine', label: 'Cuarentena' },
          ],
        },
      ],
    },
  ];
}

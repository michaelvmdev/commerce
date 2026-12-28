import type { FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export const CUSTOMER_STATUS: LabelMap = {
  active: ['Activo', 'success'],
  credit_hold: ['Crédito retenido', 'warning'],
  blocked: ['Bloqueado', 'destructive'],
};

export const CREDIT_STATUS: LabelMap = {
  pending: ['Crédito por aprobar', 'warning'],
  active: ['Crédito activo', 'success'],
  suspended: ['Crédito suspendido', 'outline'],
  rejected: ['Crédito rechazado', 'destructive'],
};

export const QUOTE_STATUS: LabelMap = {
  draft: ['Borrador', 'secondary'],
  pending_approval: ['Por aprobar', 'warning'],
  sent: ['Enviada', 'default'],
  accepted: ['Aceptada', 'success'],
  rejected: ['Rechazada', 'destructive'],
  expired: ['Vencida', 'outline'],
};

export const TERMS_OPTIONS = [
  { value: '15', label: '15 días' },
  { value: '30', label: '30 días' },
  { value: '60', label: '60 días' },
];

export interface Contact {
  readonly id?: string;
  readonly name: string;
  readonly role: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isPrimary: boolean;
}

export interface CustomerRow {
  readonly id: string;
  readonly documentNumber: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly status: string;
  readonly creditStatus: string | null;
  readonly creditLimitCents: number;
  readonly paymentTermsDays: number;
  readonly creditRequestPending: boolean;
  readonly version: number;
}

export interface CustomerView {
  readonly id: string;
  readonly documentNumber: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly fiscalAddress: string;
  readonly ubigeoCode: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isWithholdingAgent: boolean;
  readonly isGoodTaxpayer: boolean;
  readonly status: string;
  readonly contacts: readonly Contact[];
  readonly credit: {
    readonly limitCents: number;
    readonly termsDays: number;
    readonly status: string;
    readonly approvedAt: string | null;
    readonly reviewOn: string | null;
    readonly notes: string | null;
    readonly request: {
      readonly limitCents: number;
      readonly termsDays: number;
      readonly approvalRequestId: string;
    } | null;
  } | null;
  readonly creditUse: {
    readonly exposureCents: number;
    readonly overdueCents: number;
    readonly oldestOverdueOn: string | null;
    readonly availableCents: number;
  };
  readonly openQuotes: number;
  readonly openOrders: number;
  readonly version: number;
}

export interface QuoteRow {
  readonly id: string;
  readonly number: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerDocument: string;
  readonly status: string;
  readonly validUntil: string;
  readonly totalCents: number;
  readonly convertedSalesOrderId: string | null;
  readonly createdAt: string;
  readonly version: number;
}

export interface QuoteView {
  readonly id: string;
  readonly number: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerDocument: string;
  readonly status: string;
  readonly currency: string;
  readonly validUntil: string;
  readonly terms: string | null;
  readonly approvalRequestId: string | null;
  readonly statusReason: string | null;
  readonly convertedSalesOrderId: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly lineNumber: number;
    readonly variantId: string;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly listUnitPriceCents: number;
    readonly discountBasisPoints: number;
    readonly unitPriceCents: number;
    readonly totalCents: number;
    readonly taxCents: number;
    readonly belowMinimum: boolean;
  }[];
  readonly totals: {
    readonly subtotalCents: number;
    readonly discountCents: number;
    readonly taxCents: number;
    readonly totalCents: number;
  };
  readonly version: number;
}

const CONTACT_FIELDS: FieldSpec[] = [
  { name: 'name', label: 'Nombre', required: true, maxLength: 160 },
  { name: 'role', label: 'Cargo', maxLength: 60 },
  { name: 'email', label: 'Correo', kind: 'email', maxLength: 254 },
  { name: 'phone', label: 'Teléfono', maxLength: 20 },
  { name: 'isPrimary', label: 'Principal', kind: 'checkbox' },
];

export function customerFields(customer?: CustomerView): FieldSpec[] {
  return [
    ...(customer
      ? []
      : [
          {
            name: 'documentNumber',
            label: 'RUC',
            required: true,
            minLength: 11,
            maxLength: 11,
            help: 'Si ya compró en la tienda con este RUC, se convierte en cliente de venta directa.',
          } satisfies FieldSpec,
        ]),
    {
      name: 'legalName',
      label: 'Razón social',
      required: true,
      maxLength: 200,
      wide: true,
      defaultValue: customer?.legalName ?? null,
    },
    {
      name: 'tradeName',
      label: 'Nombre comercial',
      maxLength: 200,
      defaultValue: customer?.tradeName ?? null,
    },
    {
      name: 'fiscalAddress',
      label: 'Domicilio fiscal',
      required: true,
      maxLength: 250,
      wide: true,
      defaultValue: customer?.fiscalAddress ?? null,
    },
    {
      name: 'ubigeoCode',
      label: 'Ubigeo',
      maxLength: 6,
      placeholder: '150131',
      defaultValue: customer?.ubigeoCode ?? null,
    },
    { name: 'email', label: 'Correo', kind: 'email', maxLength: 254, defaultValue: customer?.email ?? null },
    { name: 'phone', label: 'Teléfono', maxLength: 20, defaultValue: customer?.phone ?? null },
    {
      name: 'isWithholdingAgent',
      label: 'Agente de retención',
      kind: 'checkbox',
      defaultValue: customer?.isWithholdingAgent ?? false,
    },
    {
      name: 'isGoodTaxpayer',
      label: 'Buen contribuyente',
      kind: 'checkbox',
      defaultValue: customer?.isGoodTaxpayer ?? false,
    },
    {
      name: 'contacts',
      label: 'Contactos',
      kind: 'lines',
      fields: CONTACT_FIELDS,
      defaultValue:
        customer?.contacts.map(({ name, role, email, phone, isPrimary }) => ({
          name,
          role,
          email,
          phone,
          isPrimary,
        })) ?? [],
    },
  ];
}

export function creditRequestFields(current: CustomerView['credit']): FieldSpec[] {
  return [
    {
      name: 'limitCents',
      label: 'Línea de crédito',
      kind: 'money',
      required: true,
      min: 0,
      defaultValue: current?.limitCents ?? null,
    },
    {
      name: 'termsDays',
      label: 'Plazo',
      kind: 'select',
      required: true,
      options: TERMS_OPTIONS,
      defaultValue: String(current?.termsDays ?? 30),
    },
    { name: 'reviewOn', label: 'Revisar el', kind: 'date' },
    { name: 'notes', label: 'Sustento', kind: 'textarea', maxLength: 2000 },
  ];
}

export interface VariantOption {
  readonly value: string;
  readonly label: string;
}

export function quoteLineFields(variants: readonly VariantOption[]): FieldSpec {
  return {
    name: 'lines',
    label: 'Líneas',
    kind: 'lines',
    required: true,
    help: 'El precio sale de la lista del cliente; el descuento alto pide aprobación.',
    fields: [
      { name: 'variantId', label: 'Producto', kind: 'select', required: true, options: [...variants] },
      { name: 'quantity', label: 'Cantidad', kind: 'integer', required: true, min: 1 },
      { name: 'discountPercent', label: 'Descuento %', kind: 'number', min: 0, max: 100 },
      { name: 'description', label: 'Descripción', maxLength: 250 },
    ],
  };
}

export function quoteFields(variants: readonly VariantOption[], quote?: QuoteView): FieldSpec[] {
  return [
    {
      ...quoteLineFields(variants),
      defaultValue:
        quote?.lines.map((line) => ({
          variantId: line.variantId,
          quantity: line.quantity,
          discountPercent: line.discountBasisPoints > 0 ? line.discountBasisPoints / 100 : null,
          description: line.description,
        })) ?? undefined,
    },
    {
      name: 'validUntil',
      label: 'Válida hasta',
      kind: 'date',
      help: 'Vacío: 15 días.',
      defaultValue: quote?.validUntil ?? null,
    },
    {
      name: 'terms',
      label: 'Condiciones',
      kind: 'textarea',
      maxLength: 2000,
      defaultValue: quote?.terms ?? null,
    },
  ];
}

export const SHIP_TO_FIELDS: FieldSpec[] = [
  { name: 'shipTo.recipientName', label: 'Recibe', required: true, maxLength: 160 },
  { name: 'shipTo.phone', label: 'Teléfono', required: true, maxLength: 20 },
  {
    name: 'shipTo.ubigeoCode',
    label: 'Ubigeo del distrito',
    required: true,
    minLength: 6,
    maxLength: 6,
    placeholder: '150131',
  },
  { name: 'shipTo.addressLine1', label: 'Dirección', required: true, maxLength: 250, wide: true },
  { name: 'shipTo.addressLine2', label: 'Interior / piso', maxLength: 250 },
  { name: 'shipTo.reference', label: 'Referencia', maxLength: 250 },
];

import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export const INVOICE_STATUS: LabelMap = {
  validated: ['Validada', 'success'],
  on_hold: ['Retenida', 'warning'],
  cancelled: ['Anulada', 'outline'],
};

export const MATCH_STATUS: LabelMap = {
  matched: ['Cuadra con la OC', 'success'],
  exception: ['Con excepción', 'warning'],
  approved_exception: ['Excepción aprobada'],
  not_required: ['Gasto sin OC', 'outline'],
};

export const APPROVAL_STATE: LabelMap = {
  pending: ['Por aprobar', 'warning'],
  approved: ['Aprobada', 'success'],
  rejected: ['Rechazada', 'destructive'],
};

export const PAYABLE_STATUS: LabelMap = {
  open: ['Por pagar'],
  scheduled: ['En lote de pago'],
  partially_paid: ['Pagada en parte', 'warning'],
  paid: ['Pagada', 'success'],
  on_hold: ['Retenida', 'warning'],
  cancelled: ['Anulada', 'outline'],
};

export const DETRACTION_STATUS: LabelMap = {
  pending: ['Por depositar', 'warning'],
  overdue: ['Vencida', 'destructive'],
  deposited: ['Depositada', 'success'],
};

export const MATCH_RESULT: LabelMap = {
  match: ['Cuadra', 'success'],
  price_diff: ['Precio distinto', 'warning'],
  qty_diff: ['Cantidad distinta', 'warning'],
  no_po: ['Sin OC', 'outline'],
  no_po_line: ['Sin línea de la OC', 'warning'],
  currency_diff: ['Otra moneda', 'warning'],
};

export const CONFORMITY: LabelMap = {
  pending: ['Plazo de disconformidad abierto', 'warning'],
  presumed: ['Conformidad presunta', 'success'],
  disconformity: ['Disconformidad registrada', 'destructive'],
};

export const PAYMENT_FORM: LabelMap = { contado: ['Contado'], credito: ['Crédito'] };

export interface InvoiceRow {
  readonly id: string;
  readonly number: string;
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly purchaseOrder: { readonly id: string; readonly number: string } | null;
  readonly issueDate: string;
  readonly receivedAt: string;
  readonly currency: string;
  readonly totalCents: number;
  readonly netToPayCents: number;
  readonly paymentForm: string;
  readonly status: string;
  readonly matchStatus: string;
  readonly approval: string | null;
  readonly conformityDeadline: string | null;
  readonly version: number;
}

export interface DetractionRow {
  readonly id: string;
  readonly invoice: { readonly id: string; readonly number: string; readonly version: number };
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly code: string;
  readonly ratePercent: string;
  readonly baseAmountCents: number;
  readonly amountCents: number;
  readonly dueDate: string;
  readonly status: string;
  readonly depositedAt: string | null;
  readonly certificateNumber: string | null;
  readonly depositAccount: string | null;
}

export interface Invoice extends InvoiceRow {
  readonly series: string;
  readonly correlative: string;
  readonly dueDate: string | null;
  readonly taxPeriod: string;
  readonly exchangeRate: string | null;
  readonly taxableBaseCents: number;
  readonly igvCents: number;
  readonly nonTaxableCents: number;
  readonly iscCents: number;
  readonly icbperCents: number;
  readonly otherTaxesCents: number;
  readonly conformity: string | null;
  readonly disconformityAt: string | null;
  readonly disconformityReason: string | null;
  readonly approvalRequestId: string | null;
  readonly statusReason: string | null;
  readonly notes: string | null;
  readonly createdBy: { readonly name: string } | null;
  readonly cancelledAt: string | null;
  readonly lines: readonly {
    readonly lineNumber: number;
    readonly description: string;
    readonly quantity: string;
    readonly unitPrice: string;
    readonly taxableBaseCents: number;
    readonly igvCents: number;
    readonly totalCents: number;
    readonly affectationCode: string | null;
    readonly variant: { readonly id: string; readonly sku: string } | null;
    readonly purchaseOrderLineId: string | null;
    readonly match: {
      readonly result: string;
      readonly priceDifferenceCents: number | null;
      readonly quantityDifference: string | null;
    } | null;
  }[];
  readonly payable: {
    readonly id: string;
    readonly netToPayCents: number;
    readonly paidCents: number;
    readonly status: string;
    readonly holdReason: string | null;
    readonly installments: readonly {
      readonly number: number;
      readonly dueDate: string;
      readonly amountCents: number;
      readonly paidCents: number;
      readonly status: string;
    }[];
  } | null;
  readonly detraction: DetractionRow | null;
  readonly files: readonly { readonly fileId: string; readonly kind: string }[];
}

export interface PayableRow {
  readonly id: string;
  readonly supplier: { readonly id: string; readonly legalName: string };
  readonly invoice: { readonly id: string; readonly number: string } | null;
  readonly currency: string;
  readonly totalCents: number;
  readonly netToPayCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  readonly status: string;
  readonly holdReason: string | null;
  readonly nextDueDate: string | null;
}

export interface AgingBucket {
  readonly currency: string;
  readonly notDueCents: number;
  readonly days1To30Cents: number;
  readonly days31To60Cents: number;
  readonly days61To90Cents: number;
  readonly over90Cents: number;
  readonly onHoldCents: number;
}

/** Factura nacional desde su XML UBL; sin OC es un gasto que pide aprobación. */
export function xmlInvoiceFields(orders: readonly FieldOption[]): FieldSpec[] {
  return [
    {
      name: 'file',
      label: 'XML de la factura',
      kind: 'file',
      required: true,
      accept: '.xml,text/xml,application/xml',
    },
    {
      name: 'purchaseOrderId',
      label: 'Orden de compra',
      kind: 'select',
      options: orders,
      help: 'Vacío: es un gasto sin OC y pide aprobación.',
    },
    {
      name: 'expenseCategoryCode',
      label: 'Categoría del gasto',
      maxLength: 40,
      help: 'Solo para los gastos sin OC (código de la regla de contabilización).',
    },
    { name: 'notes', label: 'Notas internas', kind: 'textarea', maxLength: 500 },
  ];
}

/** Factura de un proveedor del exterior, sin XML: se registra a mano. */
export function foreignInvoiceFields(
  suppliers: readonly FieldOption[],
  orders: readonly FieldOption[],
): FieldSpec[] {
  return [
    {
      name: 'supplierId',
      label: 'Proveedor del exterior',
      kind: 'select',
      required: true,
      options: suppliers,
    },
    { name: 'number', label: 'Número', required: true, maxLength: 20, placeholder: 'INV-2026-0042' },
    { name: 'issueDate', label: 'Emisión', kind: 'date', required: true },
    { name: 'dueDate', label: 'Vencimiento', kind: 'date', help: 'Vacío: al contado.' },
    {
      name: 'currency',
      label: 'Moneda',
      kind: 'select',
      required: true,
      defaultValue: 'USD',
      options: [
        { value: 'USD', label: 'Dólares (USD)' },
        { value: 'PEN', label: 'Soles (PEN)' },
      ],
    },
    { name: 'purchaseOrderId', label: 'Orden de compra', kind: 'select', options: orders },
    { name: 'expenseCategoryCode', label: 'Categoría del gasto', maxLength: 40 },
    { name: 'notes', label: 'Notas internas', kind: 'textarea', maxLength: 500 },
    {
      name: 'lines',
      label: 'Líneas',
      kind: 'lines',
      required: true,
      wide: true,
      fields: [
        { name: 'description', label: 'Descripción', required: true, maxLength: 250 },
        { name: 'quantity', label: 'Cantidad', required: true, maxLength: 20, placeholder: '10' },
        { name: 'unitValue', label: 'Valor unitario', required: true, maxLength: 24, placeholder: '12.50' },
      ],
    },
  ];
}

export const DEPOSIT_FIELDS: FieldSpec[] = [
  { name: 'depositedAt', label: 'Fecha del depósito', kind: 'date', required: true },
  { name: 'certificateNumber', label: 'Número de la constancia', required: true, maxLength: 30 },
  {
    name: 'depositAccount',
    label: 'Cuenta de detracciones',
    maxLength: 30,
    help: 'Solo si difiere de la del XML.',
  },
];

/** Facturas a las que todavía se les puede registrar la disconformidad (8 días hábiles). */
export const canDisconform = (invoice: Invoice, today: string): boolean =>
  invoice.status !== 'cancelled' &&
  invoice.conformity === 'pending' &&
  invoice.conformityDeadline !== null &&
  invoice.conformityDeadline >= today;

import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export const PSP_STATUS: LabelMap = {
  open: ['Por liquidar', 'warning'],
  partially_paid: ['Liquidada en parte', 'warning'],
  paid: ['Liquidada', 'success'],
  cancelled: ['Devuelta', 'outline'],
};

export const CREDIT_KIND: LabelMap = {
  refund: ['Reembolso'],
  chargeback: ['Contracargo', 'destructive'],
  reversal: ['Contracargo ganado', 'success'],
};

export const SETTLEMENT_STATUS: LabelMap = {
  exception: ['Con excepciones', 'destructive'],
  matched: ['Cruzada', 'warning'],
  deposited: ['Depositada', 'success'],
};

export const SETTLEMENT_ITEM_KIND: LabelMap = {
  charge: ['Cargo'],
  refund: ['Reembolso'],
  chargeback: ['Contracargo'],
};

export const CLOSING_STATUS: LabelMap = {
  ok: ['Sin excepciones', 'success'],
  exceptions: ['Con excepciones', 'warning'],
  closed: ['Cerrado', 'secondary'],
};

export const CLOSING_CHECK: LabelMap = {
  order_without_charge: ['Pedido sin cobro'],
  order_without_invoice: ['Pedido sin comprobante'],
  invoice_not_accepted: ['Comprobante sin aceptar'],
  refund_without_credit_note: ['Reembolso sin nota de crédito'],
  charge_not_settled: ['Cargo sin liquidar'],
  settlement_item_unmatched: ['Fila de liquidación sin cruzar'],
  settlement_not_deposited: ['Liquidación sin depositar'],
  fee_mismatch: ['Comisión distinta'],
};

export const CUSTOMER_RECEIVABLE_STATUS: LabelMap = {
  open: ['Por cobrar', 'warning'],
  partially_paid: ['Cobrada en parte', 'warning'],
  paid: ['Cobrada', 'success'],
  overdue: ['Vencida', 'destructive'],
  cancelled: ['Anulada', 'outline'],
};

export const RECEIPT_STATUS: LabelMap = {
  unidentified: ['Por identificar', 'destructive'],
  identified: ['Identificado', 'warning'],
  partially_applied: ['Aplicado en parte', 'warning'],
  applied: ['Aplicado', 'success'],
};

export const RECEIPT_MEDIUM: LabelMap = {
  transfer: ['Transferencia'],
  deposit: ['Depósito'],
  check: ['Cheque'],
  cash: ['Efectivo'],
};

export const COLLECTION_ACTION: LabelMap = {
  call: ['Llamada'],
  email: ['Correo'],
  whatsapp: ['WhatsApp'],
  visit: ['Visita'],
  letter: ['Carta'],
  note: ['Nota'],
};

export interface PspReceivableRow {
  readonly id: string;
  readonly provider: string;
  readonly chargeId: string;
  readonly salesOrderId: string | null;
  readonly salesOrderNumber: string | null;
  readonly customerName: string | null;
  readonly currency: string;
  readonly totalCents: number;
  readonly creditedCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  readonly estimatedFeeCents: number | null;
  readonly status: string;
  readonly chargedAt: string;
}

export interface PspReceivable extends PspReceivableRow {
  readonly credits: readonly {
    readonly id: string;
    readonly kind: string;
    readonly externalId: string;
    readonly returnExternalId: string | null;
    readonly amountCents: number;
    readonly occurredAt: string;
  }[];
  readonly settlements: readonly {
    readonly settlementId: string;
    readonly externalId: string;
    readonly settlementDate: string;
    readonly kind: string;
    readonly amountCents: number;
    readonly feeCents: number;
    readonly feeTaxCents: number;
  }[];
  readonly version: number;
}

interface SettlementTotals {
  readonly grossCents: number;
  readonly feesCents: number;
  readonly feesTaxCents: number;
  readonly refundsCents: number;
  readonly chargebacksCents: number;
  readonly netCents: number;
}

export interface SettlementRow extends SettlementTotals {
  readonly id: string;
  readonly provider: string;
  readonly externalId: string;
  readonly settlementDate: string;
  readonly currency: string;
  readonly status: string;
  readonly items: number;
  readonly unmatchedItems: number;
  readonly depositedAt: string | null;
}

export interface Settlement extends SettlementTotals {
  readonly id: string;
  readonly provider: string;
  readonly externalId: string;
  readonly settlementDate: string;
  readonly currency: string;
  readonly status: string;
  readonly depositedAt: string | null;
  readonly depositReference: string | null;
  readonly createdBy: { readonly name: string | null } | null;
  readonly items: readonly {
    readonly id: string;
    readonly kind: string;
    readonly chargeId: string;
    readonly amountCents: number;
    readonly feeCents: number;
    readonly feeTaxCents: number;
    readonly receivableId: string | null;
    readonly matched: boolean;
    readonly exception: string | null;
  }[];
  readonly createdAt: string;
  readonly version: number;
}

export interface Closing {
  readonly date: string;
  readonly status: string;
  readonly summary: {
    readonly paidOrders: number;
    readonly salesCents: number;
    readonly chargesCents: number;
    readonly refundsCents: number;
    readonly invoicesIssued: number;
    readonly creditNotesIssued: number;
    readonly settlementsNetCents: number;
    readonly exceptionsByCheck: Readonly<Record<string, number>>;
    readonly closingNotes: string | null;
  };
  readonly exceptions: readonly {
    readonly check: string;
    readonly reference: string;
    readonly message: string;
    readonly amountCents: number | null;
  }[];
  readonly closedBy: { readonly name: string | null } | null;
  readonly closedAt: string | null;
  readonly updatedAt: string;
}

export interface CustomerReceivableRow {
  readonly id: string;
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly salesOrderNumber: string | null;
  readonly customer: { readonly id: string; readonly name: string; readonly documentNumber: string };
  readonly issueDate: string;
  readonly dueDate: string;
  readonly currency: string;
  readonly totalCents: number;
  readonly withheldCents: number;
  readonly paidCents: number;
  readonly balanceCents: number;
  readonly status: string;
  readonly daysOverdue: number;
}

export interface CustomerReceivable extends CustomerReceivableRow {
  readonly installments: readonly {
    readonly id: string;
    readonly number: number;
    readonly dueDate: string;
    readonly amountCents: number;
    readonly paidCents: number;
    readonly balanceCents: number;
    readonly status: string;
    readonly applications: readonly {
      readonly receiptId: string;
      readonly receiptNumber: string;
      readonly amountCents: number;
      readonly appliedAt: string;
    }[];
  }[];
  readonly actions: readonly {
    readonly id: string;
    readonly action: string;
    readonly channel: string;
    readonly contactName: string | null;
    readonly result: string | null;
    readonly promiseDate: string | null;
    readonly promiseAmountCents: number | null;
    readonly performedBy: { readonly id: string; readonly name: string } | null;
    readonly dunningOffsetDays: number | null;
    readonly performedAt: string;
  }[];
}

interface AgingAmounts {
  readonly current: number;
  readonly d1_30: number;
  readonly d31_60: number;
  readonly d61_90: number;
  readonly over_90: number;
  readonly totalCents: number;
}

export interface AgingReport {
  readonly date: string;
  readonly customers: readonly (AgingAmounts & {
    readonly customerId: string;
    readonly customerName: string;
    readonly documentNumber: string;
  })[];
  readonly totals: AgingAmounts;
}

export interface ReceiptRow {
  readonly id: string;
  readonly number: string;
  readonly customer: { readonly id: string; readonly name: string; readonly documentNumber: string } | null;
  readonly bankAccount: {
    readonly id: string;
    readonly bankName: string;
    readonly accountNumber: string;
  } | null;
  readonly medium: string;
  readonly operationNumber: string | null;
  readonly receiptDate: string;
  readonly amountCents: number;
  readonly appliedCents: number;
  readonly availableCents: number;
  readonly status: string;
  readonly version: number;
}

export interface Receipt extends ReceiptRow {
  readonly notes: string | null;
  readonly createdBy: { readonly id: string; readonly name: string } | null;
  readonly createdAt: string;
  readonly applications: readonly {
    readonly installmentId: string;
    readonly receivableId: string;
    readonly invoiceNumber: string;
    readonly installmentNumber: number;
    readonly amountCents: number;
    readonly appliedAt: string;
  }[];
}

const optionsOfMap = (map: LabelMap): FieldOption[] =>
  Object.entries(map).map(([value, [label]]) => ({ value, label }));

/** Reporte de liquidación de Culqi (o de un marketplace) copiado fila por fila. */
export const SETTLEMENT_FIELDS: FieldSpec[] = [
  {
    name: 'provider',
    label: 'Quién liquida',
    defaultValue: 'culqi',
    maxLength: 20,
    help: '`culqi` o el código de la cuenta del marketplace en minúsculas.',
  },
  { name: 'externalId', label: 'Id de la liquidación', required: true, maxLength: 80 },
  { name: 'settlementDate', label: 'Fecha', kind: 'date', required: true },
  {
    name: 'currency',
    label: 'Moneda',
    kind: 'select',
    defaultValue: 'PEN',
    options: [
      { value: 'PEN', label: 'Soles (PEN)' },
      { value: 'USD', label: 'Dólares (USD)' },
    ],
  },
  {
    name: 'declaredNetCents',
    label: 'Neto del reporte',
    kind: 'money',
    required: true,
    help: 'Lo que se deposita: debe cuadrar con las filas.',
  },
  {
    name: 'items',
    label: 'Filas',
    kind: 'lines',
    required: true,
    wide: true,
    minItems: 1,
    fields: [
      {
        name: 'kind',
        label: 'Tipo',
        kind: 'select',
        required: true,
        defaultValue: 'charge',
        options: optionsOfMap(SETTLEMENT_ITEM_KIND),
      },
      { name: 'chargeId', label: 'Cargo', required: true, maxLength: 80, placeholder: 'chr_…' },
      { name: 'amountCents', label: 'Monto bruto', kind: 'money', required: true, min: 0.01 },
      { name: 'feeCents', label: 'Comisión sin IGV', kind: 'money', min: 0 },
      { name: 'feeTaxCents', label: 'IGV de la comisión', kind: 'money', min: 0 },
    ],
  },
];

export const SETTLEMENT_DEPOSIT_FIELDS: FieldSpec[] = [
  { name: 'depositedAt', label: 'Depositada el', kind: 'datetime', required: true },
  { name: 'reference', label: 'Operación del banco', maxLength: 80, emptyAs: 'null' },
];

/** Cobro de un cliente B2B; sin cliente queda por identificar. */
export function receiptFields(
  customers: readonly FieldOption[],
  accounts: readonly FieldOption[],
  today: string,
): FieldSpec[] {
  return [
    {
      name: 'customerId',
      label: 'Cliente',
      kind: 'select',
      options: customers,
      help: 'Vacío: el cobro queda por identificar.',
    },
    {
      name: 'companyBankAccountId',
      label: 'Cuenta donde entró',
      kind: 'select',
      options: accounts,
      defaultValue: accounts.length === 1 ? accounts[0]?.value : undefined,
      help: 'Cuenta en soles de la empresa (no la de detracciones).',
    },
    {
      name: 'medium',
      label: 'Medio',
      kind: 'select',
      required: true,
      defaultValue: 'transfer',
      options: optionsOfMap(RECEIPT_MEDIUM),
    },
    {
      name: 'operationNumber',
      label: 'Número de operación',
      maxLength: 40,
      help: 'Obligatorio salvo en efectivo.',
    },
    { name: 'receiptDate', label: 'Fecha', kind: 'date', required: true, defaultValue: today },
    { name: 'amountCents', label: 'Monto', kind: 'money', required: true, min: 0.01 },
    { name: 'notes', label: 'Notas', kind: 'textarea', maxLength: 500 },
  ];
}

/** Aplicar un cobro: sin filas, a las cuotas más antiguas del cliente. */
export function applyFields(
  receipt: ReceiptRow,
  customers: readonly FieldOption[],
  installments: readonly FieldOption[],
): FieldSpec[] {
  return [
    ...(receipt.customer === null
      ? ([
          { name: 'customerId', label: 'Cliente', kind: 'select', required: true, options: customers },
        ] satisfies FieldSpec[])
      : []),
    {
      name: 'allocations',
      label: 'Cuotas',
      kind: 'lines',
      emptyAs: 'omit',
      wide: true,
      help: 'Vacío: se aplica a las cuotas más antiguas primero.',
      fields: [
        { name: 'installmentId', label: 'Cuota', kind: 'select', required: true, options: installments },
        { name: 'amountCents', label: 'Monto', kind: 'money', required: true, min: 0.01 },
      ],
    },
  ];
}

export function collectionActionFields(today: string): FieldSpec[] {
  return [
    {
      name: 'action',
      label: 'Gestión',
      kind: 'select',
      required: true,
      defaultValue: 'call',
      options: optionsOfMap(COLLECTION_ACTION),
    },
    { name: 'contactName', label: 'Con quién', maxLength: 160 },
    { name: 'result', label: 'Resultado', kind: 'textarea', required: true, minLength: 3, maxLength: 1000 },
    {
      name: 'promiseDate',
      label: 'Promesa de pago',
      kind: 'date',
      help: `Desde hoy (${today}) hasta 180 días; con su monto.`,
    },
    { name: 'promiseAmountCents', label: 'Monto prometido', kind: 'money', min: 0.01 },
  ];
}

/** Días y montos de un tramo de antigüedad en el orden de la tabla. */
export const AGING_BUCKETS = [
  ['current', 'Por vencer'],
  ['d1_30', '1–30 días'],
  ['d31_60', '31–60'],
  ['d61_90', '61–90'],
  ['over_90', 'Más de 90'],
] as const;

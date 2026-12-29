import type { FieldOption, FieldSpec } from '@/components/action/fields';
import { formatDate, formatMoney } from '@/lib/format';
import type { LabelMap } from '@/lib/labels';

export const ACCOUNT_KIND: LabelMap = {
  current: ['Corriente'],
  savings: ['Ahorros'],
  detraction: ['Detracciones', 'outline'],
};

export const BATCH_STATUS: LabelMap = {
  draft: ['Borrador', 'secondary'],
  pending_approval: ['Por aprobar', 'warning'],
  approved: ['Aprobado'],
  executing: ['En ejecución', 'warning'],
  completed: ['Completado', 'success'],
  cancelled: ['Anulado', 'outline'],
};

export const PAYMENT_STATUS: LabelMap = {
  draft: ['Borrador', 'secondary'],
  approved: ['Por pagar'],
  sent: ['Pagado', 'success'],
  confirmed: ['Conciliado', 'success'],
  failed: ['Fallido', 'destructive'],
  voided: ['Anulado', 'outline'],
};

export const PAYMENT_MEDIUM: LabelMap = {
  transfer: ['Transferencia'],
  deposit: ['Depósito'],
  check: ['Cheque'],
  cash: ['Efectivo'],
};

export const LINE_STATUS: LabelMap = {
  unreconciled: ['Sin conciliar', 'warning'],
  reconciled: ['Conciliada', 'success'],
  ignored: ['Ignorada', 'outline'],
};

/** Partidas de una línea del extracto: las cuatro primeras llevan su documento. */
export const MATCH_TYPE: LabelMap = {
  supplier_payment: ['Pago a proveedor'],
  psp_settlement: ['Liquidación de pasarela'],
  detraction: ['Detracción'],
  customs_declaration: ['DAM'],
  bank_fee: ['Comisión bancaria'],
  itf: ['ITF'],
  interest: ['Intereses'],
  internal_transfer: ['Transferencia entre cuentas'],
  other: ['Otro concepto'],
};

export const ENTITY_MATCH = new Set([
  'supplier_payment',
  'psp_settlement',
  'detraction',
  'customs_declaration',
]);

export interface CompanyBankAccount {
  readonly id: string;
  readonly bankName: string;
  readonly kind: string;
  readonly currency: string;
  readonly accountNumber: string;
  readonly cci: string | null;
  readonly accountingAccount: string | null;
  readonly isActive: boolean;
  readonly sourceOfBatches: number;
}

export interface InstallmentToPay {
  readonly installmentId: string;
  readonly number: number;
  readonly dueDate: string;
  readonly overdue: boolean;
  readonly currency: string;
  readonly amountCents: number;
  readonly paidCents: number;
  readonly reservedCents: number;
  readonly availableCents: number;
  readonly invoice: { readonly id: string; readonly number: string; readonly totalCents: number };
  readonly supplier: { readonly id: string; readonly legalName: string; readonly status: string };
  readonly payableToAccount: boolean;
}

export interface BatchRow {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly currency: string;
  readonly scheduledDate: string;
  readonly totalCents: number;
  readonly payments: number;
  readonly sourceAccount: {
    readonly id: string;
    readonly bankName: string;
    readonly accountNumber: string;
  } | null;
  readonly preparedBy: { readonly id: string; readonly name: string } | null;
  readonly createdAt: string;
  readonly version: number;
}

export interface BatchPayment {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly supplier: { readonly id: string; readonly legalName: string; readonly documentNumber: string };
  readonly supplierAccount: {
    readonly id: string;
    readonly bankName: string;
    readonly accountNumber: string;
    readonly cci: string | null;
    readonly holderName: string;
  } | null;
  readonly amountCents: number;
  readonly currency: string;
  readonly medium: string | null;
  readonly operationNumber: string | null;
  readonly paymentDate: string | null;
  readonly exchangeRate: string | null;
  readonly bankFeeCents: number;
  readonly failureReason: string | null;
  readonly allocations: readonly {
    readonly installmentId: string;
    readonly installmentNumber: number;
    readonly dueDate: string;
    readonly invoice: { readonly id: string; readonly number: string };
    readonly amountCents: number;
  }[];
}

export interface Batch extends BatchRow {
  readonly statusReason: string | null;
  readonly notes: string | null;
  readonly approvalRequestId: string | null;
  readonly approvedAt: string | null;
  readonly executedAt: string | null;
  readonly cancelledAt: string | null;
  readonly paymentList: readonly BatchPayment[];
}

export interface PaymentRow {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly batch: { readonly id: string; readonly number: string } | null;
  readonly supplier: { readonly id: string; readonly legalName: string };
  readonly currency: string;
  readonly amountCents: number;
  readonly medium: string | null;
  readonly operationNumber: string | null;
  readonly paymentDate: string | null;
}

export interface StatementRow {
  readonly id: string;
  readonly bankAccountId: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly currency: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly openingBalanceCents: number;
  readonly closingBalanceCents: number;
  readonly lines: number;
  readonly reconciledLines: number;
  readonly pendingLines: number;
  readonly pendingAmountCents: number;
  readonly importedAt: string;
  readonly importedBy: string | null;
}

export interface StatementLine {
  readonly id: string;
  readonly date: string;
  readonly description: string;
  readonly reference: string | null;
  readonly amountCents: number;
  readonly balanceCents: number | null;
  readonly externalId: string | null;
  readonly status: string;
  readonly matches: readonly {
    readonly type: string;
    readonly entityId: string | null;
    readonly label: string | null;
    readonly amountCents: number;
    readonly note: string | null;
    readonly reconciledAt: string;
    readonly reconciledBy: string | null;
  }[];
}

export interface Statement extends StatementRow {
  readonly items: readonly StatementLine[];
  readonly outstanding: readonly {
    readonly type: string;
    readonly id: string;
    readonly label: string;
    readonly date: string | null;
    readonly amountCents: number;
  }[];
  readonly outstandingCents: number;
}

export interface Candidate {
  readonly type: string;
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly date: string | null;
  /** Sin signo: el signo lo da el tipo. */
  readonly amountCents: number;
  readonly feeCents: number;
  readonly exactAmount: boolean;
  readonly mentioned: boolean;
  readonly daysApart: number | null;
}

export interface LineCandidates {
  readonly line: {
    readonly id: string;
    readonly statementId: string;
    readonly currency: string;
    readonly date: string;
    readonly description: string;
    readonly reference: string | null;
    readonly amountCents: number;
    readonly status: string;
  };
  readonly candidates: readonly Candidate[];
}

const optionsOfMap = (map: LabelMap, keys?: readonly string[]): FieldOption[] =>
  (keys ?? Object.keys(map)).map((value) => ({ value, label: map[value]?.[0] ?? value }));

export const accountLabel = (account: {
  readonly bankName: string;
  readonly accountNumber: string;
  readonly currency?: string;
}): string => `${account.bankName} ${account.currency ?? ''} ${account.accountNumber}`.replace(/\s+/g, ' ');

/** Cuenta de la empresa: número, tipo y moneda solo al crearla; luego se activa o desactiva. */
export function bankAccountFields(account?: CompanyBankAccount): FieldSpec[] {
  return [
    ...(account === undefined
      ? ([
          {
            name: 'kind',
            label: 'Tipo',
            kind: 'select',
            required: true,
            defaultValue: 'current',
            options: optionsOfMap(ACCOUNT_KIND),
            help: 'La de detracciones solo en soles.',
          },
          {
            name: 'currency',
            label: 'Moneda',
            kind: 'select',
            required: true,
            defaultValue: 'PEN',
            options: [
              { value: 'PEN', label: 'Soles (PEN)' },
              { value: 'USD', label: 'Dólares (USD)' },
            ],
          },
          { name: 'accountNumber', label: 'Número de cuenta', required: true, maxLength: 30 },
        ] satisfies FieldSpec[])
      : []),
    {
      name: 'bankName',
      label: 'Banco',
      required: true,
      minLength: 2,
      maxLength: 80,
      placeholder: 'BCP',
      defaultValue: account?.bankName,
    },
    { name: 'cci', label: 'CCI', maxLength: 30, help: '20 dígitos.', defaultValue: account?.cci },
    {
      name: 'accountingAccount',
      label: 'Cuenta contable',
      maxLength: 10,
      placeholder: '1041',
      help: 'Del PCGE (10xx), para los asientos.',
      defaultValue: account?.accountingAccount,
    },
    ...(account === undefined
      ? []
      : ([
          { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: account.isActive },
        ] satisfies FieldSpec[])),
  ];
}

export const installmentOption = (installment: InstallmentToPay): FieldOption => ({
  value: installment.installmentId,
  label: `${installment.supplier.legalName} · ${installment.invoice.number} cuota ${installment.number} · vence ${formatDate(installment.dueDate)} · ${formatMoney(installment.availableCents, installment.currency)}`,
});

/** Lote de pagos: una fila por cuota; sin monto se paga todo lo libre de la cuota. */
export function batchFields(
  accounts: readonly FieldOption[],
  installments: readonly FieldOption[],
  today: string,
  preselected: readonly string[] = [],
): FieldSpec[] {
  return [
    {
      name: 'companyBankAccountId',
      label: 'Cuenta de origen',
      kind: 'select',
      required: true,
      options: accounts,
      defaultValue: accounts.length === 1 ? accounts[0]?.value : undefined,
      help: 'Define la moneda del lote: las cuotas deben ser de esa moneda.',
    },
    { name: 'scheduledDate', label: 'Fecha programada', kind: 'date', required: true, defaultValue: today },
    { name: 'notes', label: 'Notas', kind: 'textarea', maxLength: 500 },
    {
      name: 'lines',
      label: 'Cuotas',
      kind: 'lines',
      required: true,
      wide: true,
      minItems: 1,
      help: 'Solo cuotas de proveedores activos con una cuenta verificada en la moneda.',
      defaultValue:
        preselected.length > 0 ? preselected.map((installmentId) => ({ installmentId })) : undefined,
      fields: [
        { name: 'installmentId', label: 'Cuota', kind: 'select', required: true, options: installments },
        { name: 'amountCents', label: 'Monto', kind: 'money', min: 0.01, help: 'Vacío: todo lo libre.' },
      ],
    },
  ];
}

export function executionFields(today: string): FieldSpec[] {
  return [
    { name: 'paymentDate', label: 'Fecha del pago', kind: 'date', required: true, defaultValue: today },
    {
      name: 'medium',
      label: 'Medio',
      kind: 'select',
      required: true,
      defaultValue: 'transfer',
      options: optionsOfMap(PAYMENT_MEDIUM),
    },
    {
      name: 'operationNumber',
      label: 'Número de operación',
      maxLength: 40,
      help: 'O el número del cheque. Obligatorio salvo en efectivo.',
    },
    { name: 'bankFeeCents', label: 'Comisión del banco', kind: 'money', min: 0 },
  ];
}

export const REASON_FIELDS: FieldSpec[] = [
  { name: 'reason', label: 'Motivo', kind: 'textarea', required: true, minLength: 3, maxLength: 250 },
];

/** Extracto del banco: saldos y líneas con signo (+ abono, − cargo). */
export function statementFields(lastPeriodTo: string | null): FieldSpec[] {
  return [
    {
      name: 'periodFrom',
      label: 'Desde',
      kind: 'date',
      required: true,
      help: lastPeriodTo === null ? undefined : `El extracto anterior llega al ${formatDate(lastPeriodTo)}.`,
    },
    { name: 'periodTo', label: 'Hasta', kind: 'date', required: true },
    {
      name: 'openingBalanceCents',
      label: 'Saldo inicial',
      kind: 'money',
      required: true,
      help: 'El saldo final del extracto anterior.',
    },
    { name: 'closingBalanceCents', label: 'Saldo final', kind: 'money', required: true },
    {
      name: 'lines',
      label: 'Movimientos',
      kind: 'lines',
      wide: true,
      help: 'Abonos en positivo y cargos en negativo; el saldo inicial más los movimientos debe dar el final.',
      fields: [
        { name: 'date', label: 'Fecha', kind: 'date', required: true },
        { name: 'description', label: 'Descripción', required: true, maxLength: 500 },
        { name: 'reference', label: 'Operación', maxLength: 80 },
        { name: 'amountCents', label: 'Monto', kind: 'money', required: true },
        { name: 'balanceCents', label: 'Saldo', kind: 'money' },
        { name: 'externalId', label: 'Id del banco', maxLength: 80 },
      ],
    },
  ];
}

/** Signo con que el documento aparece en el banco (los pagos, detracciones y DAM son cargos). */
export const signedAmount = (candidate: Candidate): number =>
  candidate.type === 'psp_settlement' ? candidate.amountCents : -candidate.amountCents;

export const candidateOption = (candidate: Candidate): FieldOption => ({
  value: candidate.id,
  label: `${MATCH_TYPE[candidate.type]?.[0] ?? candidate.type} ${candidate.label} · ${formatMoney(signedAmount(candidate))}${candidate.date === null ? '' : ` · ${formatDate(candidate.date)}`}`,
});

/**
 * Conciliación a mano: partidas que suman la línea. Si hay un documento por el monto exacto, lo
 * propone como primera partida.
 */
export function reconcileFields(data: LineCandidates): FieldSpec[] {
  const best = data.candidates.find((candidate) => candidate.exactAmount) ?? null;
  return [
    {
      name: 'matches',
      label: 'Partidas',
      kind: 'lines',
      required: true,
      wide: true,
      minItems: 1,
      help: 'Con el signo de la línea; una comisión o el ITF van como partidas sin documento.',
      defaultValue: [
        best === null
          ? { type: data.line.amountCents < 0 ? 'bank_fee' : 'other', amountCents: data.line.amountCents }
          : { type: best.type, entityId: best.id, amountCents: signedAmount(best) },
      ],
      fields: [
        { name: 'type', label: 'Tipo', kind: 'select', required: true, options: optionsOfMap(MATCH_TYPE) },
        {
          name: 'entityId',
          label: 'Documento',
          kind: 'select',
          options: data.candidates.map(candidateOption),
          help: 'Para pagos, liquidaciones, detracciones y DAM.',
        },
        { name: 'amountCents', label: 'Monto', kind: 'money', required: true },
        {
          name: 'note',
          label: 'Nota',
          maxLength: 250,
          help: 'Obligatoria en transferencias y otros conceptos.',
        },
      ],
    },
  ];
}

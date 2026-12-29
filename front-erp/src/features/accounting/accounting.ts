import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

/** Contabilidad del ERP (`/accounting`, doc 16): tipos de las respuestas, etiquetas y formularios. */

export const JOURNALS: LabelMap = {
  VEN: ['Ventas'],
  COM: ['Compras'],
  CAJ: ['Caja y bancos'],
  INV: ['Inventarios'],
  GEN: ['General'],
  APE: ['Apertura'],
  CIE: ['Cierre'],
};

/** Diarios en los que la persona puede registrar un asiento manual (`CIE` lo llena el sistema). */
export const MANUAL_JOURNALS = ['GEN', 'VEN', 'COM', 'CAJ', 'INV'] as const;

export const ENTRY_STATUS: LabelMap = {
  draft: ['Borrador', 'secondary'],
  pending_approval: ['Por aprobar', 'warning'],
  posted: ['Contabilizado', 'success'],
  reversed: ['Extornado', 'outline'],
};

export const SOURCE_TYPE: LabelMap = {
  invoice: ['Comprobante de venta'],
  inventory_document: ['Documento de inventario'],
  supplier_invoice: ['Factura de proveedor'],
  supplier_payment: ['Pago a proveedor'],
  detraction: ['Detracción'],
  customs_declaration: ['DAM'],
  psp_settlement: ['Liquidación de pasarela'],
  bank_statement_line: ['Línea de extracto'],
  pos_session: ['Turno de caja'],
  manual_journal_entry: ['Asiento manual'],
  fx_revaluation: ['Diferencia de cambio'],
};

export const MANUAL_STATUS: LabelMap = {
  draft: ['Borrador', 'secondary'],
  pending_approval: ['Por aprobar', 'warning'],
  approved: ['Aprobado'],
  posted: ['Contabilizado', 'success'],
  cancelled: ['Anulado', 'outline'],
};

export const MANUAL_KIND: LabelMap = {
  manual: ['Ajuste'],
  opening: ['Saldos de apertura'],
  payroll: ['Planilla'],
};

export const PERIOD_STATUS: LabelMap = {
  open: ['Abierto', 'success'],
  closed: ['Cerrado', 'outline'],
};

export const CHECK_STATUS: LabelMap = {
  ok: ['Listo', 'success'],
  failed: ['Pendiente', 'destructive'],
  not_applicable: ['No aplica', 'outline'],
};

export const NATURE: LabelMap = { debit: ['Deudora'], credit: ['Acreedora'] };

export const STATEMENTS = [
  { value: 'balance_sheet', label: 'Situación financiera' },
  { value: 'income_nature', label: 'Resultados por naturaleza' },
  { value: 'income_function', label: 'Resultados por función' },
] as const;
export type StatementKind = (typeof STATEMENTS)[number]['value'];

/** Tipos de documento de identidad SUNAT (tabla 2) de los terceros. */
export const PARTY_DOC_TYPES: readonly FieldOption[] = [
  { value: '6', label: 'RUC' },
  { value: '1', label: 'DNI' },
  { value: '4', label: 'Carné de extranjería' },
  { value: '7', label: 'Pasaporte' },
  { value: '0', label: 'Otro' },
];

export interface EntryRow {
  readonly id: string;
  readonly period: string;
  readonly journalCode: string;
  readonly entryNumber: number;
  readonly cuo: string;
  readonly date: string;
  readonly description: string;
  readonly status: string;
  readonly isAutomatic: boolean;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly reversalOfId: string | null;
  readonly reversedById: string | null;
  readonly totalCents: number;
}

export interface EntryLine {
  readonly lineNumber: number;
  readonly accountCode: string;
  readonly accountName: string;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly currency: string;
  readonly foreignAmountCents: number | null;
  readonly exchangeRate: string | null;
  readonly thirdParty: { readonly docType: string; readonly docNumber: string; readonly name: string } | null;
  readonly document: {
    readonly typeCode: string;
    readonly series: string;
    readonly number: string;
    readonly date: string | null;
  } | null;
  readonly costCenter: string | null;
}

export interface EntryDetail extends EntryRow {
  readonly rule: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly postedBy: string | null;
  readonly postedAt: string | null;
  readonly lines: readonly EntryLine[];
}

export interface PendingView {
  readonly from: string | null;
  readonly to: string | null;
  readonly issues: readonly {
    readonly sourceType: string;
    readonly sourceId: string;
    readonly sourceDate: string;
    readonly reference: string;
    readonly code: string;
    readonly message: string;
    readonly firstSeenAt: string;
    readonly lastSeenAt: string;
  }[];
  readonly waiting: readonly {
    readonly sourceType: string;
    readonly label: string;
    readonly count: number;
    readonly oldest: string | null;
  }[];
}

export interface PeriodRow {
  readonly year: number;
  readonly month: number;
  readonly status: string;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly reopenedAt: string | null;
  readonly entries: number;
}

export interface Checklist {
  readonly period: string;
  readonly status: string;
  readonly items: readonly {
    readonly code: string;
    readonly title: string;
    readonly blocking: boolean;
    readonly status: string;
    readonly detail: string;
  }[];
}

export interface TrialBalance {
  readonly period: string;
  readonly rows: readonly {
    readonly accountCode: string;
    readonly accountName: string;
    readonly nature: string;
    readonly openingCents: number;
    readonly debitCents: number;
    readonly creditCents: number;
    readonly closingCents: number;
  }[];
  readonly totals: { readonly debitCents: number; readonly creditCents: number };
}

interface ReportAccount {
  readonly code: string;
  readonly name: string;
  readonly nature: string;
}

export interface Ledger {
  readonly account: ReportAccount;
  readonly period: string;
  readonly openingCents: number;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly closingCents: number;
  readonly movements: {
    readonly items: readonly {
      readonly entryId: string;
      readonly date: string;
      readonly journalCode: string;
      readonly entryNumber: number;
      readonly cuo: string;
      readonly lineNumber: number;
      readonly accountCode: string;
      readonly description: string;
      readonly thirdParty: {
        readonly docType: string | null;
        readonly docNumber: string;
        readonly name: string | null;
      } | null;
      readonly document: {
        readonly typeCode: string;
        readonly series: string | null;
        readonly number: string | null;
      } | null;
      readonly debitCents: number;
      readonly creditCents: number;
      readonly balanceCents: number;
    }[];
    readonly total: number;
    readonly page: number;
    readonly pageSize: number;
  };
}

export interface AccountAnalysis {
  readonly account: ReportAccount;
  readonly date: string;
  readonly totalCents: number;
  readonly withoutThirdPartyCents: number;
  readonly thirdParties: readonly {
    readonly docType: string | null;
    readonly docNumber: string;
    readonly name: string | null;
    readonly debitCents: number;
    readonly creditCents: number;
    readonly balanceCents: number;
    readonly documents: readonly {
      readonly typeCode: string | null;
      readonly series: string | null;
      readonly number: string | null;
      readonly documentDate: string | null;
      readonly dueDate: string | null;
      readonly balanceCents: number;
    }[];
  }[];
}

export interface StatementNode {
  readonly code: string;
  readonly name: string;
  readonly sign: 1 | -1;
  readonly amountCents: number;
  readonly accounts: readonly {
    readonly code: string;
    readonly name: string;
    readonly amountCents: number;
  }[];
  readonly children: readonly StatementNode[];
}

export interface FinancialStatement {
  readonly statement: StatementKind;
  readonly period: string;
  readonly lines: readonly StatementNode[];
  readonly totalCents: number;
  readonly excluded: readonly {
    readonly code: string;
    readonly name: string;
    readonly amountCents: number;
  }[];
  readonly unmapped: readonly {
    readonly code: string;
    readonly name: string;
    readonly balanceCents: number;
  }[];
}

export interface StatementLineInput {
  readonly code: string;
  readonly name: string;
  readonly parentCode: string | null;
  readonly sortOrder: number;
  readonly sign: 1 | -1;
  readonly isHidden: boolean;
  readonly accounts: readonly { readonly accountCode: string; readonly sign: 1 | -1 }[];
}

export interface AccountRow {
  readonly code: string;
  readonly name: string;
  readonly parentCode: string | null;
  readonly level: number;
  readonly element: number;
  readonly nature: string;
  readonly type: string;
  readonly isPostable: boolean;
  readonly requiresThirdParty: boolean;
  readonly requiresDocument: boolean;
  readonly requiresCostCenter: boolean;
  readonly isMonetary: boolean;
  readonly currency: string | null;
  readonly isActive: boolean;
  readonly hasEntries: boolean;
}

export interface PostingRuleLine {
  readonly lineNumber: number;
  readonly side: 'debit' | 'credit';
  readonly accountCode: string | null;
  readonly determinationKey: string | null;
  readonly amountSource: string;
  readonly conditions: Readonly<Record<string, unknown>> | null;
  readonly withCostCenter: boolean;
  readonly withParty: boolean;
}

export interface PostingRule {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly eventType: string;
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly journalCode: string;
  readonly descriptionTemplate: string | null;
  readonly priority: number;
  readonly isActive: boolean;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly lines: readonly PostingRuleLine[];
}

export interface EventType {
  readonly eventType: string;
  readonly description: string;
  readonly dimensions: readonly string[];
  readonly amounts: readonly string[];
  readonly itemDimensions?: readonly string[];
  readonly itemAmounts?: readonly string[];
}

export interface Determination {
  readonly id: string;
  readonly key: string;
  readonly dimensions: Readonly<Record<string, string>>;
  readonly accountCode: string;
  readonly priority: number;
  readonly validFrom: string;
  readonly validTo: string | null;
}

export interface ManualLine {
  readonly accountCode: string;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly currency: string;
  readonly foreignAmountCents: number | null;
  readonly exchangeRate: string | null;
  readonly party: { readonly docType: string; readonly docNumber: string; readonly name: string } | null;
  readonly document: {
    readonly typeCode: string;
    readonly series: string;
    readonly number: string;
    readonly date: string;
  } | null;
  readonly costCenterId: string | null;
  readonly description: string | null;
}

export interface ManualEntry {
  readonly id: string;
  readonly code: string;
  readonly number: number;
  readonly kind: string;
  readonly journalCode: string;
  readonly date: string;
  readonly description: string;
  readonly totalCents: number;
  readonly status: string;
  readonly statusReason: string | null;
  readonly approvalRequestId: string | null;
  readonly journalEntryId: string | null;
  readonly createdByName: string | null;
  readonly createdAt: string;
  readonly postedAt: string | null;
  readonly cuo: string | null;
  readonly version: number;
  readonly lines: readonly ManualLine[];
}

export interface RevaluationResult {
  readonly entryId: string | null;
  readonly cuo: string | null;
  readonly lines: number;
  readonly gainCents: number;
  readonly lossCents: number;
}

/** `YYYY-MM` → «diciembre 2026». */
export function periodLabel(period: string): string {
  const [year, month] = period.split('-').map(Number);
  if (year === undefined || month === undefined || Number.isNaN(year) || Number.isNaN(month)) return period;
  const name = new Intl.DateTimeFormat('es-PE', { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, month - 1, 1)),
  );
  return `${name} ${year}`;
}

export const periodOf = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

/** El mes anterior al de `today` (`YYYY-MM-DD`): el que se suele cerrar. */
export function previousPeriod(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return month === 1 ? periodOf(year - 1, 12) : periodOf(year, month - 1);
}

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
export const periodParam = (value: string | undefined): string | undefined =>
  value !== undefined && PERIOD.test(value) ? value : undefined;

/** Saldo con signo para mostrar: deudor positivo, acreedor «(…)». */
export const balanceLabel = (cents: number, format: (value: number) => string) =>
  cents < 0 ? `(${format(-cents)})` : format(cents);

const journalOptions = MANUAL_JOURNALS.map((code) => ({
  value: code,
  label: `${code} · ${JOURNALS[code]?.[0]}`,
}));

/** Línea del asiento manual: el monto va al debe o al haber, con tercero y comprobante opcionales. */
const MANUAL_LINE_FIELDS: FieldSpec[] = [
  { name: 'accountCode', label: 'Cuenta', kind: 'text', required: true, maxLength: 20, placeholder: '6211' },
  { name: 'debitCents', label: 'Debe', kind: 'money', defaultValue: 0 },
  { name: 'creditCents', label: 'Haber', kind: 'money', defaultValue: 0 },
  { name: 'description', label: 'Glosa', kind: 'text', maxLength: 250 },
  { name: 'party.docType', label: 'Tipo doc. tercero', kind: 'select', options: PARTY_DOC_TYPES },
  { name: 'party.docNumber', label: 'N.º doc. tercero', kind: 'text', maxLength: 20 },
  { name: 'party.name', label: 'Tercero', kind: 'text', maxLength: 200 },
  { name: 'document.typeCode', label: 'Tipo comprobante', kind: 'text', maxLength: 2, placeholder: '01' },
  { name: 'document.series', label: 'Serie', kind: 'text', maxLength: 20 },
  { name: 'document.number', label: 'Número', kind: 'text', maxLength: 20 },
  { name: 'document.date', label: 'Fecha comprobante', kind: 'date' },
];

/** Las filas de `lines` se leen por el nombre del campo tal cual: el tercero y el comprobante, aplanados. */
export function flatLine(line: ManualLine): Record<string, unknown> {
  return {
    accountCode: line.accountCode,
    debitCents: line.debitCents,
    creditCents: line.creditCents,
    description: line.description ?? undefined,
    'party.docType': line.party?.docType,
    'party.docNumber': line.party?.docNumber,
    'party.name': line.party?.name,
    'document.typeCode': line.document?.typeCode,
    'document.series': line.document?.series,
    'document.number': line.document?.number,
    'document.date': line.document?.date,
  };
}

/** Alta o edición de un asiento manual (en soles; los asientos en dólares van por la plantilla CSV). */
export function manualEntryFields(today: string, entry?: ManualEntry): FieldSpec[] {
  return [
    {
      name: 'kind',
      label: 'Tipo',
      kind: 'select',
      required: true,
      options: [
        { value: 'manual', label: 'Ajuste' },
        { value: 'opening', label: 'Saldos de apertura (diario APE, 1 de enero)' },
        { value: 'payroll', label: 'Resumen de planilla' },
      ],
      defaultValue: entry?.kind ?? 'manual',
    },
    {
      name: 'journalCode',
      label: 'Diario',
      kind: 'select',
      options: journalOptions,
      defaultValue: entry?.journalCode ?? 'GEN',
      help: 'Los saldos de apertura van siempre al diario de apertura.',
    },
    { name: 'date', label: 'Fecha', kind: 'date', required: true, defaultValue: entry?.date ?? today },
    {
      name: 'description',
      label: 'Glosa',
      kind: 'text',
      required: true,
      maxLength: 250,
      defaultValue: entry?.description,
      wide: true,
    },
    {
      name: 'lines',
      label: 'Líneas',
      kind: 'lines',
      minItems: 2,
      fields: MANUAL_LINE_FIELDS,
      defaultValue: entry?.lines.map(flatLine) ?? [{}, {}],
      help: 'El debe y el haber deben cuadrar. El tercero y el comprobante se exigen en las cuentas que los piden.',
    },
  ];
}

/** Carga desde la plantilla CSV (planilla o saldos de apertura). */
export function manualImportFields(today: string): FieldSpec[] {
  return [
    {
      name: 'file',
      label: 'CSV con la plantilla',
      kind: 'file',
      required: true,
      accept: '.csv,text/csv',
    },
    {
      name: 'kind',
      label: 'Tipo',
      kind: 'select',
      required: true,
      options: [
        { value: 'payroll', label: 'Resumen de planilla' },
        { value: 'opening', label: 'Saldos de apertura' },
        { value: 'manual', label: 'Ajuste' },
      ],
      defaultValue: 'payroll',
    },
    { name: 'journalCode', label: 'Diario', kind: 'select', options: journalOptions, defaultValue: 'GEN' },
    { name: 'date', label: 'Fecha', kind: 'date', required: true, defaultValue: today },
    { name: 'description', label: 'Glosa', kind: 'text', required: true, maxLength: 250 },
  ];
}

const FLAG_FIELDS = (account?: AccountRow): FieldSpec[] => [
  {
    name: 'requiresThirdParty',
    label: 'Exige tercero',
    kind: 'checkbox',
    defaultValue: account?.requiresThirdParty ?? false,
  },
  {
    name: 'requiresDocument',
    label: 'Exige comprobante',
    kind: 'checkbox',
    defaultValue: account?.requiresDocument ?? false,
  },
  {
    name: 'requiresCostCenter',
    label: 'Exige centro de costo',
    kind: 'checkbox',
    defaultValue: account?.requiresCostCenter ?? false,
  },
  {
    name: 'isMonetary',
    label: 'Partida monetaria (se revalúa si es en dólares)',
    kind: 'checkbox',
    defaultValue: account?.isMonetary ?? false,
  },
  {
    name: 'currency',
    label: 'Moneda',
    kind: 'select',
    options: [
      { value: 'PEN', label: 'Soles' },
      { value: 'USD', label: 'Dólares' },
    ],
    defaultValue: account?.currency ?? undefined,
    help: 'Vacío: cualquier moneda.',
  },
];

/** Subcuenta nueva bajo `parent` (el padre pasa a ser de agrupación) o edición de una existente. */
export function accountFields(account?: AccountRow, parentCode?: string): FieldSpec[] {
  if (account !== undefined) {
    return [
      {
        name: 'name',
        label: 'Nombre',
        kind: 'text',
        required: true,
        maxLength: 200,
        defaultValue: account.name,
      },
      { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: account.isActive },
      ...FLAG_FIELDS(account),
    ];
  }
  return [
    {
      name: 'parentCode',
      label: 'Cuenta padre',
      kind: 'text',
      required: true,
      maxLength: 12,
      defaultValue: parentCode,
      placeholder: '639',
    },
    {
      name: 'code',
      label: 'Código',
      kind: 'text',
      required: true,
      maxLength: 12,
      defaultValue: parentCode,
      help: 'Empieza con el código del padre y es más largo.',
    },
    { name: 'name', label: 'Nombre', kind: 'text', required: true, maxLength: 200 },
    {
      name: 'nature',
      label: 'Naturaleza',
      kind: 'select',
      options: [
        { value: 'debit', label: 'Deudora' },
        { value: 'credit', label: 'Acreedora' },
      ],
      help: 'Vacío: la del padre.',
    },
    ...FLAG_FIELDS(),
  ];
}

const VALIDITY = (validFrom: string, validTo: string | null | undefined): FieldSpec[] => [
  { name: 'validFrom', label: 'Vigente desde', kind: 'date', required: true, defaultValue: validFrom },
  { name: 'validTo', label: 'Vigente hasta', kind: 'date', defaultValue: validTo ?? undefined },
];

/**
 * Regla de contabilización: evento, condiciones, diario y líneas al debe y al haber. Al editar, el código
 * y el evento no cambian: van en el cuerpo fijo de la acción.
 */
export function ruleFields(events: readonly EventType[], today: string, rule?: PostingRule): FieldSpec[] {
  return [
    ...(rule === undefined
      ? ([
          {
            name: 'code',
            label: 'Código',
            kind: 'text',
            required: true,
            maxLength: 60,
            placeholder: 'sales-invoice',
          },
          {
            name: 'eventType',
            label: 'Evento',
            kind: 'select',
            required: true,
            options: events.map((event) => ({ value: event.eventType, label: event.description })),
          },
        ] satisfies FieldSpec[])
      : []),
    { name: 'name', label: 'Nombre', kind: 'text', required: true, maxLength: 160, defaultValue: rule?.name },
    {
      name: 'journalCode',
      label: 'Diario',
      kind: 'select',
      required: true,
      options: Object.entries(JOURNALS)
        .filter(([code]) => code !== 'APE' && code !== 'CIE')
        .map(([code, [label]]) => ({ value: code, label: `${code} · ${label}` })),
      defaultValue: rule?.journalCode,
    },
    {
      name: 'conditions',
      label: 'Condiciones del documento (JSON)',
      kind: 'json',
      defaultValue:
        rule === undefined || Object.keys(rule.conditions).length === 0 ? undefined : rule.conditions,
      placeholder: '{ "docType": "factura" }',
      help: 'Sobre las dimensiones del evento; vacío, todos los documentos.',
      wide: true,
    },
    {
      name: 'descriptionTemplate',
      label: 'Glosa',
      kind: 'text',
      maxLength: 250,
      defaultValue: rule?.descriptionTemplate ?? undefined,
      placeholder: 'Venta {document}',
    },
    {
      name: 'priority',
      label: 'Prioridad',
      kind: 'integer',
      defaultValue: rule?.priority ?? 0,
      help: 'Gana la mayor entre las que cumplen.',
    },
    { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: rule?.isActive ?? true },
    ...VALIDITY(rule?.validFrom ?? today, rule?.validTo),
    {
      name: 'lines',
      label: 'Líneas',
      kind: 'lines',
      minItems: 2,
      defaultValue: rule?.lines.map((line) => ({
        ...line,
        accountCode: line.accountCode ?? undefined,
        determinationKey: line.determinationKey ?? undefined,
        conditions: line.conditions ?? undefined,
      })) ?? [{ side: 'debit' }, { side: 'credit' }],
      fields: [
        {
          name: 'side',
          label: 'Lado',
          kind: 'select',
          required: true,
          options: [
            { value: 'debit', label: 'Debe' },
            { value: 'credit', label: 'Haber' },
          ],
        },
        { name: 'accountCode', label: 'Cuenta fija', kind: 'text', maxLength: 20 },
        { name: 'determinationKey', label: 'o clave de determinación', kind: 'text', maxLength: 60 },
        {
          name: 'amountSource',
          label: 'Monto',
          kind: 'text',
          required: true,
          maxLength: 80,
          placeholder: 'items.baseCents',
        },
        { name: 'conditions', label: 'Condiciones (JSON)', kind: 'json' },
        { name: 'withParty', label: 'Con tercero y comprobante', kind: 'checkbox' },
        { name: 'withCostCenter', label: 'Con centro de costo', kind: 'checkbox' },
      ],
      help: 'Cada línea lleva una cuenta fija o una clave de determinación; `items.<monto>` hace una línea por ítem.',
    },
  ];
}

/** Determinación de cuenta: clave + dimensiones («matchType: itf») → cuenta, con vigencia. */
export function determinationFields(today: string, determination?: Determination): FieldSpec[] {
  return [
    {
      name: 'key',
      label: 'Clave',
      kind: 'text',
      required: true,
      maxLength: 60,
      defaultValue: determination?.key,
      placeholder: 'bank_concept',
    },
    {
      name: 'dimensions',
      label: 'Dimensiones',
      kind: 'pairs',
      defaultValue: determination?.dimensions,
      placeholder: 'matchType: itf',
      help: 'Vacío: la cuenta por defecto de la clave.',
    },
    {
      name: 'accountCode',
      label: 'Cuenta',
      kind: 'text',
      required: true,
      maxLength: 20,
      defaultValue: determination?.accountCode,
    },
    { name: 'priority', label: 'Prioridad', kind: 'integer', defaultValue: determination?.priority ?? 0 },
    ...VALIDITY(determination?.validFrom ?? today, determination?.validTo),
  ];
}

export const REASON_FIELD: FieldSpec = {
  name: 'reason',
  label: 'Motivo',
  kind: 'textarea',
  required: true,
  minLength: 3,
  maxLength: 200,
};

const TABS = {
  entries: { href: '/contabilidad', label: 'Asientos' },
  manual: { href: '/contabilidad/manuales', label: 'Asientos manuales' },
  pending: { href: '/contabilidad/pendientes', label: 'Pendientes' },
  periods: { href: '/contabilidad/periodos', label: 'Periodos y cierre' },
} as const;

export const entryTabs = (active: keyof typeof TABS) =>
  Object.entries(TABS).map(([key, tab]) => ({ ...tab, active: key === active }));

const BOOK_TABS = {
  trial: { href: '/contabilidad/balance', label: 'Balance de comprobación' },
  ledger: { href: '/contabilidad/mayor', label: 'Libro mayor' },
  analysis: { href: '/contabilidad/analisis', label: 'Análisis de cuenta' },
  statements: { href: '/contabilidad/estados', label: 'Estados financieros' },
} as const;

export const bookTabs = (active: keyof typeof BOOK_TABS) =>
  Object.entries(BOOK_TABS).map(([key, tab]) => ({ ...tab, active: key === active }));

const SETUP_TABS = {
  accounts: { href: '/contabilidad/plan', label: 'Plan de cuentas' },
  rules: { href: '/contabilidad/reglas', label: 'Reglas' },
  determinations: { href: '/contabilidad/determinaciones', label: 'Determinación de cuentas' },
} as const;

export const setupTabs = (active: keyof typeof SETUP_TABS) =>
  Object.entries(SETUP_TABS).map(([key, tab]) => ({ ...tab, active: key === active }));

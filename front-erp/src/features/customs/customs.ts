import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export interface ImportFileRow {
  readonly id: string;
  readonly number: string;
  readonly supplier: { readonly id: string; readonly legalName: string };
  readonly warehouse: { readonly id: string; readonly code: string };
  readonly incoterm: string | null;
  readonly transportMode: string;
  readonly transportDocument: string | null;
  readonly expectedArrival: string | null;
  readonly status: 'open' | 'liquidated' | 'cancelled';
  readonly orders: number;
  readonly pendingCostsCents: number;
  readonly liquidatedCents: number;
  readonly createdAt: string;
}

export interface Declaration {
  readonly id: string;
  readonly number: string;
  readonly declaredOn: string;
  readonly customsAgent: string | null;
  readonly exchangeRate: string;
  readonly cifUsdCents: number;
  readonly dutiesCents: number;
  readonly igvCents: number;
  readonly ipmCents: number;
  readonly perceptionCents: number;
  readonly totalCents: number;
  readonly status: string;
  readonly paidOn: string | null;
  readonly operationNumber: string | null;
  readonly reconciled: boolean;
  readonly version: number;
}

export interface ImportCost {
  readonly id: string;
  readonly concept: string;
  readonly description: string;
  readonly source: {
    readonly type: 'supplier_invoice' | 'customs_declaration';
    readonly id: string;
    readonly number: string;
  };
  readonly currency: string;
  readonly amountCents: number;
  readonly exchangeRate: string | null;
  readonly amountPenCents: number;
  readonly basis: string;
  readonly liquidation: { readonly id: string; readonly number: string } | null;
}

export interface ImportFile extends Omit<ImportFileRow, 'orders'> {
  readonly originCountry: string | null;
  readonly notes: string | null;
  readonly cancelReason: string | null;
  readonly version: number;
  readonly ordersClosed: boolean;
  readonly orders: readonly {
    readonly id: string;
    readonly number: string;
    readonly status: string;
    readonly currency: string;
    readonly totalCents: number;
    readonly incoterm: string | null;
  }[];
  readonly declarations: readonly Declaration[];
  readonly costs: readonly ImportCost[];
  readonly liquidations: readonly {
    readonly id: string;
    readonly number: string;
    readonly sequence: number;
    readonly totalCents: number;
    readonly inventoryCents: number;
    readonly costOfSalesCents: number;
    readonly createdAt: string;
  }[];
}

export interface Liquidation {
  readonly id: string;
  readonly number: string;
  readonly sequence: number;
  readonly importFile: { readonly id: string; readonly number: string };
  readonly inventoryDocument: { readonly id: string; readonly number: string };
  readonly totalCents: number;
  readonly inventoryCents: number;
  readonly costOfSalesCents: number;
  readonly createdBy: string | null;
  readonly createdAt: string;
  readonly lines: readonly {
    readonly variantId: string;
    readonly sku: string;
    readonly name: string;
    readonly quantity: number;
    readonly valueCents: number;
    readonly weightGrams: number | null;
    readonly allocatedCents: number;
    readonly inventoryCents: number;
    readonly costOfSalesCents: number;
    readonly unitAddedCents: number;
    readonly allocations: readonly { readonly costId: string; readonly cents: number }[];
  }[];
}

export const FILE_STATUS: LabelMap = {
  open: ['Abierto', 'warning'],
  liquidated: ['Liquidado', 'success'],
  cancelled: ['Anulado', 'outline'],
};

export const DECLARATION_STATUS: LabelMap = {
  registered: ['Por pagar', 'warning'],
  paid: ['Pagada', 'success'],
};

export const TRANSPORT: LabelMap = {
  sea: ['Marítimo'],
  air: ['Aéreo'],
  land: ['Terrestre'],
  courier: ['Courier'],
};

export const CONCEPT: LabelMap = {
  freight: ['Flete'],
  insurance: ['Seguro'],
  customs_agent: ['Agente de aduanas'],
  storage: ['Almacenaje'],
  local_transport: ['Transporte local'],
  customs_duties: ['Derechos de aduana'],
  other: ['Otro'],
};

export const BASIS: LabelMap = {
  value: ['Por valor'],
  weight: ['Por peso'],
  quantity: ['Por cantidad'],
};

export const INCOTERMS = [
  'EXW',
  'FCA',
  'FAS',
  'FOB',
  'CFR',
  'CIF',
  'CPT',
  'CIP',
  'DAP',
  'DPU',
  'DDP',
] as const;

const option = (map: LabelMap, value: string): FieldOption => ({ value, label: map[value]?.[0] ?? value });

/** Expediente nuevo o edición; las OC se eligen entre las del exterior que se pueden importar. */
export function fileFields(input: {
  readonly suppliers: readonly FieldOption[];
  readonly orders: readonly FieldOption[];
  readonly file?: ImportFile;
}): FieldSpec[] {
  const { file } = input;
  const orderOptions = file
    ? [
        ...file.orders.map((order) => ({ value: order.id, label: order.number })),
        ...input.orders.filter((order) => !file.orders.some((own) => own.id === order.value)),
      ]
    : input.orders;
  return [
    ...(file
      ? []
      : ([
          {
            name: 'supplierId',
            label: 'Proveedor del exterior',
            kind: 'select',
            required: true,
            options: input.suppliers,
            wide: true,
          },
        ] satisfies FieldSpec[])),
    ...(file && file.status !== 'open'
      ? []
      : ([
          {
            name: 'purchaseOrderIds',
            label: 'Órdenes de compra',
            kind: 'multiselect',
            required: !file,
            options: orderOptions,
            defaultValue: file?.orders.map((order) => order.id),
            help: 'Del mismo proveedor y almacén; aprobadas, enviadas o recibidas',
          },
        ] satisfies FieldSpec[])),
    {
      name: 'incoterm',
      label: 'Incoterm',
      kind: 'select',
      options: INCOTERMS.map((value) => ({ value, label: value })),
      defaultValue: file?.incoterm ?? undefined,
      help: 'Vacío: el de las OC',
    },
    {
      name: 'transportMode',
      label: 'Transporte',
      kind: 'select',
      required: true,
      options: ['sea', 'air', 'land', 'courier'].map((value) => option(TRANSPORT, value)),
      defaultValue: file?.transportMode ?? 'sea',
    },
    {
      name: 'transportDocument',
      label: 'Documento de transporte',
      maxLength: 40,
      placeholder: 'BL, AWB o carta porte',
      defaultValue: file?.transportDocument ?? undefined,
    },
    {
      name: 'originCountry',
      label: 'País de origen',
      maxLength: 2,
      minLength: 2,
      placeholder: 'CN',
      help: 'Código ISO de 2 letras',
      defaultValue: file?.originCountry ?? undefined,
    },
    {
      name: 'expectedArrival',
      label: 'Llegada estimada',
      kind: 'date',
      defaultValue: file?.expectedArrival ?? undefined,
    },
    {
      name: 'notes',
      label: 'Notas',
      kind: 'textarea',
      maxLength: 500,
      wide: true,
      defaultValue: file?.notes ?? undefined,
    },
  ];
}

export function declarationFields(agents: readonly FieldOption[]): FieldSpec[] {
  const pen = (name: string, label: string): FieldSpec => ({ name, label, kind: 'money', emptyAs: 'omit' });
  const usd = (name: string, label: string, required = false): FieldSpec => ({
    name,
    label,
    kind: 'money',
    currency: 'USD',
    required,
    ...(required ? {} : { emptyAs: 'omit' as const }),
  });
  return [
    {
      name: 'number',
      label: 'Número de la DAM',
      required: true,
      placeholder: '118-2026-10-123456',
      help: 'Aduana-año-régimen-número',
    },
    { name: 'declaredOn', label: 'Fecha de numeración', kind: 'date', required: true },
    { name: 'customsAgentSupplierId', label: 'Agente de aduanas', kind: 'select', options: agents },
    {
      name: 'exchangeRate',
      label: 'Tipo de cambio',
      required: true,
      placeholder: '3.750000',
      help: 'El de la DAM, hasta 6 decimales',
    },
    usd('fobUsdCents', 'FOB', true),
    usd('freightUsdCents', 'Flete'),
    usd('insuranceUsdCents', 'Seguro'),
    pen('adValoremCents', 'Ad valorem'),
    pen('iscCents', 'ISC'),
    pen('igvCents', 'IGV'),
    pen('ipmCents', 'IPM'),
    pen('perceptionCents', 'Percepción'),
    pen('feesCents', 'Tasa de despacho'),
    pen('otherCents', 'Otros tributos'),
  ];
}

export function paymentFields(accounts: readonly FieldOption[]): FieldSpec[] {
  return [
    { name: 'paidOn', label: 'Fecha de pago', kind: 'date', required: true },
    {
      name: 'companyBankAccountId',
      label: 'Cuenta de cargo',
      kind: 'select',
      required: true,
      options: accounts,
    },
    { name: 'operationNumber', label: 'N.º de operación', required: true, maxLength: 40 },
  ];
}

export function costFields(invoices: readonly FieldOption[]): FieldSpec[] {
  return [
    {
      name: 'supplierInvoiceId',
      label: 'Factura de proveedor',
      kind: 'select',
      required: true,
      options: invoices,
      wide: true,
    },
    {
      name: 'concept',
      label: 'Concepto',
      kind: 'select',
      required: true,
      options: ['freight', 'insurance', 'customs_agent', 'storage', 'local_transport', 'other'].map((value) =>
        option(CONCEPT, value),
      ),
    },
    {
      name: 'basis',
      label: 'Se reparte',
      kind: 'select',
      required: true,
      options: ['value', 'weight', 'quantity'].map((value) => option(BASIS, value)),
      defaultValue: 'value',
      help: 'Por peso exige el peso de cada variante',
    },
    { name: 'description', label: 'Descripción', required: true, minLength: 3, maxLength: 200, wide: true },
    {
      name: 'amountCents',
      label: 'Monto sin IGV',
      kind: 'money',
      emptyAs: 'omit',
      help: 'En la moneda de la factura; vacío: todo lo que queda de su base',
    },
  ];
}

/** Lo que falta para liquidar, o `null` si se puede. */
export function liquidationBlocker(file: ImportFile): string | null {
  if (file.status === 'cancelled') return 'El expediente está anulado.';
  if (!file.ordersClosed) return 'Faltan recibir órdenes de compra.';
  if (!file.costs.some((cost) => cost.liquidation === null)) return 'No hay gastos por liquidar.';
  return null;
}

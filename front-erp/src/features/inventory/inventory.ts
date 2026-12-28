import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export const WAREHOUSE_KIND: LabelMap = {
  central: ['Central'],
  store: ['Tienda'],
  transit: ['En tránsito'],
  returns: ['Devoluciones'],
  consignment: ['Consignación'],
  third_party: ['De terceros'],
};

export const LOCATION_KIND: LabelMap = {
  receiving: ['Recepción'],
  storage: ['Almacenaje'],
  picking: ['Picking'],
  shipping: ['Despacho'],
  quarantine: ['Cuarentena'],
  transit: ['Tránsito'],
  virtual: ['Virtual'],
};

export const STOCK_STATUS: LabelMap = {
  available: ['Disponible', 'success'],
  quarantine: ['Cuarentena', 'warning'],
  damaged: ['Dañado', 'destructive'],
  expired: ['Vencido', 'outline'],
};

export const ONLINE_STATUS: LabelMap = {
  in_stock: ['Con stock', 'success'],
  low_stock: ['Stock bajo', 'warning'],
  out_of_stock: ['Agotado', 'outline'],
};

export const DOCUMENT_TYPE: LabelMap = {
  initial_balance: ['Saldo inicial'],
  count_adjustment: ['Ajuste por conteo'],
  shrinkage: ['Merma'],
  damage: ['Daño'],
  theft: ['Robo'],
  internal_consumption: ['Consumo interno'],
  status_change: ['Cambio de estado'],
  sale_shipment: ['Salida por venta'],
  customer_return: ['Devolución de cliente'],
  purchase_receipt: ['Entrada por compra'],
  cost_revaluation: ['Revaloración de costo'],
};

export const DOCUMENT_STATUS: LabelMap = {
  pending_approval: ['Por aprobar', 'warning'],
  posted: ['Contabilizado', 'success'],
  cancelled: ['Anulado', 'outline'],
};

export const DIRECTION: LabelMap = {
  in: ['Entrada', 'success'],
  out: ['Salida', 'warning'],
  none: ['Interno', 'outline'],
};

export const RESERVATION_CHANNEL: LabelMap = {
  ecommerce: ['Tienda online'],
  b2b: ['Venta directa'],
  marketplace: ['Marketplace'],
  pos: ['Punto de venta'],
};

export interface Warehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: string;
  readonly ubigeoCode: string | null;
  readonly address: string | null;
  readonly sellsOnline: boolean;
  readonly onlineBufferUnits: number;
  readonly priority: number;
  readonly isActive: boolean;
  readonly locations: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string | null;
    readonly kind: string;
    readonly isDefault: boolean;
    readonly isActive: boolean;
  }[];
}

export interface StockRow {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly productId: string;
  readonly productName: string;
  readonly onHand: number;
  readonly blocked: number;
  readonly reserved: number;
  readonly networkReserved: number;
  readonly sellable: number;
  readonly status: string;
  readonly averageUnitCostCents: number | null;
  readonly valueCents: number;
}

export interface Reservation {
  readonly id: string;
  readonly channel: string;
  readonly orderId: string;
  readonly orderLineId: string;
  readonly variantId: string;
  readonly sku: string;
  readonly quantity: number;
  readonly status: string;
  readonly warehouseCode: string | null;
  readonly expiresAt: string | null;
  readonly confirmedAt: string | null;
  readonly releasedAt: string | null;
  readonly releaseReason: string | null;
  readonly createdAt: string;
}

export interface StockDetail {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly productName: string;
  readonly valuation: {
    readonly quantity: number;
    readonly valueCents: number;
    readonly averageUnitCostCents: number | null;
  };
  readonly online: {
    readonly available: number;
    readonly networkReserved: number;
    readonly sellable: number;
    readonly status: string;
  };
  readonly warehouses: readonly {
    readonly warehouseId: string;
    readonly code: string;
    readonly name: string;
    readonly onHand: number;
    readonly blocked: number;
    readonly reserved: number;
    readonly available: number;
  }[];
  readonly balances: readonly {
    readonly warehouseCode: string;
    readonly locationId: string;
    readonly locationCode: string;
    readonly status: string;
    readonly quantity: number;
  }[];
  readonly reservations: readonly Reservation[];
}

export interface Movement {
  readonly id: string;
  readonly occurredAt: string;
  readonly documentId: string;
  readonly documentNumber: string;
  readonly documentType: string;
  readonly variantId: string;
  readonly sku: string;
  readonly warehouseCode: string;
  readonly locationCode: string;
  readonly direction: string;
  readonly quantity: number;
  readonly fromStatus: string | null;
  readonly toStatus: string | null;
  readonly unitCostCents: number;
  readonly totalCostCents: number;
  readonly balanceQuantityAfter: number | null;
  readonly averageCostAfterCents: number | null;
  readonly sunatOperationType: string | null;
}

export interface DocumentSummary {
  readonly id: string;
  readonly number: string;
  readonly type: string;
  readonly status: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly reference: string | null;
  readonly notes: string | null;
  readonly occurredAt: string;
  readonly createdBy: string | null;
  readonly lineCount: number;
  readonly units: number;
  readonly approvalRequestId: string | null;
  readonly postedAt: string | null;
  readonly cancelledAt: string | null;
}

export interface DocumentDetail extends DocumentSummary {
  readonly postedBy: string | null;
  readonly cancelReason: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly variantId: string;
    readonly sku: string;
    readonly name: string;
    readonly locationCode: string | null;
    readonly direction: string;
    readonly quantity: number;
    readonly fromStatus: string | null;
    readonly toStatus: string | null;
    readonly unitCostCents: number | null;
    readonly valueCents: number | null;
  }[];
  readonly movements: readonly Movement[];
}

/** Costo en céntimos que puede traer decimales (promedio ponderado): se muestra al céntimo. */
export const roundCents = (cents: number | null): number | null =>
  cents === null ? null : Math.round(cents);

const statusOptions = (): FieldOption[] =>
  Object.entries(STOCK_STATUS).map(([value, [label]]) => ({ value, label }));

export function warehouseFields(warehouse?: Warehouse): FieldSpec[] {
  return [
    ...(warehouse
      ? []
      : ([
          { name: 'code', label: 'Código', required: true, maxLength: 20, placeholder: 'TDA01' },
          {
            name: 'kind',
            label: 'Tipo',
            kind: 'select',
            required: true,
            defaultValue: 'central',
            options: Object.entries(WAREHOUSE_KIND).map(([value, [label]]) => ({ value, label })),
          },
        ] satisfies FieldSpec[])),
    { name: 'name', label: 'Nombre', required: true, maxLength: 120, defaultValue: warehouse?.name },
    {
      name: 'ubigeoCode',
      label: 'Ubigeo',
      placeholder: '150101',
      help: 'Para asignar los pedidos al almacén más cercano.',
      emptyAs: 'null',
      defaultValue: warehouse?.ubigeoCode,
    },
    {
      name: 'address',
      label: 'Dirección',
      maxLength: 250,
      emptyAs: 'null',
      defaultValue: warehouse?.address,
    },
    {
      name: 'priority',
      label: 'Prioridad',
      kind: 'integer',
      required: true,
      help: 'Mayor primero al asignar.',
      defaultValue: warehouse?.priority ?? 100,
    },
    {
      name: 'onlineBufferUnits',
      label: 'Colchón para la tienda',
      kind: 'integer',
      required: true,
      min: 0,
      max: 1000,
      help: 'Unidades por SKU que no se ofrecen en línea.',
      defaultValue: warehouse?.onlineBufferUnits ?? 0,
    },
    {
      name: 'sellsOnline',
      label: 'Su stock se vende en la tienda online',
      kind: 'checkbox',
      defaultValue: warehouse?.sellsOnline ?? true,
    },
    { name: 'isActive', label: 'Activo', kind: 'checkbox', defaultValue: warehouse?.isActive ?? true },
  ];
}

export const LOCATION_FIELDS: FieldSpec[] = [
  { name: 'code', label: 'Código', required: true, maxLength: 40, placeholder: 'A-01-2' },
  { name: 'name', label: 'Nombre', maxLength: 120, emptyAs: 'null' },
  {
    name: 'kind',
    label: 'Tipo',
    kind: 'select',
    required: true,
    defaultValue: 'storage',
    options: Object.entries(LOCATION_KIND)
      .filter(([value]) => value !== 'virtual')
      .map(([value, [label]]) => ({ value, label })),
  },
];

/** Los tres documentos que se registran a mano en el ERP (los demás los crean otros módulos). */
export type ManualDocument = 'initial_balance' | 'adjustment' | 'status_change';

export const ADJUSTMENT_TYPES = ['count_adjustment', 'shrinkage', 'damage', 'theft', 'internal_consumption'];

/** Documento manual: cabecera común y líneas según el tipo. */
export function documentFields(
  kind: ManualDocument,
  warehouses: readonly Warehouse[],
  variants: readonly FieldOption[],
): FieldSpec[] {
  const head: FieldSpec[] = [
    ...(kind === 'adjustment'
      ? ([
          {
            name: 'type',
            label: 'Tipo de ajuste',
            kind: 'select',
            required: true,
            options: ADJUSTMENT_TYPES.map((value) => ({ value, label: DOCUMENT_TYPE[value]?.[0] ?? value })),
          },
        ] satisfies FieldSpec[])
      : []),
    {
      name: 'warehouseId',
      label: 'Almacén',
      kind: 'select',
      required: true,
      options: warehouses
        .filter((warehouse) => warehouse.isActive)
        .map((warehouse) => ({ value: warehouse.id, label: `${warehouse.code} · ${warehouse.name}` })),
    },
    {
      name: 'reason',
      label: 'Motivo',
      kind: 'textarea',
      required: kind !== 'initial_balance',
      minLength: kind === 'initial_balance' ? undefined : 3,
      maxLength: 500,
    },
    { name: 'reference', label: 'Referencia', maxLength: 120, placeholder: 'Acta, conteo, informe…' },
    { name: 'occurredAt', label: 'Fecha', kind: 'datetime', help: 'Vacío: ahora.' },
  ];
  const variant: FieldSpec = {
    name: 'variantId',
    label: 'SKU',
    kind: 'select',
    required: true,
    options: variants,
  };
  const quantity: FieldSpec = {
    name: 'quantity',
    label: 'Unidades',
    kind: 'integer',
    required: true,
    min: 1,
  };
  const lineFields: FieldSpec[] =
    kind === 'initial_balance'
      ? [
          variant,
          quantity,
          { name: 'unitCostCents', label: 'Costo unitario sin IGV', kind: 'money', required: true, min: 0 },
          {
            name: 'toStatus',
            label: 'Estado',
            kind: 'select',
            defaultValue: 'available',
            options: statusOptions(),
          },
        ]
      : kind === 'adjustment'
        ? [
            variant,
            quantity,
            {
              name: 'direction',
              label: 'Sentido',
              kind: 'select',
              defaultValue: 'out',
              help: 'Solo el ajuste por conteo puede ser una entrada.',
              options: [
                { value: 'out', label: 'Salida' },
                { value: 'in', label: 'Entrada' },
              ],
            },
          ]
        : [
            variant,
            quantity,
            {
              name: 'fromStatus',
              label: 'De',
              kind: 'select',
              required: true,
              defaultValue: 'available',
              options: statusOptions(),
            },
            {
              name: 'toStatus',
              label: 'A',
              kind: 'select',
              required: true,
              defaultValue: 'quarantine',
              options: statusOptions(),
            },
          ];
  return [...head, { name: 'lines', label: 'Líneas', kind: 'lines', required: true, fields: lineFields }];
}

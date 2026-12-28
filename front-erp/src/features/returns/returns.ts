import type { FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export const RECEIPT_STATUS: LabelMap = {
  awaiting: ['Por recibir', 'warning'],
  inspected: ['Inspeccionada', 'success'],
};

export const DESTINATION: LabelMap = {
  stock: ['Al stock disponible'],
  quarantine: ['A cuarentena'],
  scrap: ['A merma (dañado)'],
  supplier: ['Para el proveedor (cuarentena)'],
};

export interface ReturnReceiptRow {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly salesOrderId: string;
  readonly salesOrderNumber: string;
  readonly warehouseName: string;
  readonly reasonName: string;
  readonly customerName: string;
  readonly units: number;
  readonly approvedAt: string;
  readonly inspectedAt: string | null;
}

export interface ReceiptItem {
  readonly id: string;
  readonly sku: string;
  readonly productName: string;
  readonly quantity: number;
  readonly requestedRefundCents: number;
  readonly unitCostCents: number | null;
  readonly condition: string | null;
  readonly destination: string | null;
  readonly accepted: boolean | null;
  readonly notes: string | null;
}

export interface ReturnReceipt {
  readonly id: string;
  readonly number: string;
  readonly externalReturnNumber: number;
  readonly externalOrderId: string;
  readonly salesOrderId: string;
  readonly salesOrderNumber: string;
  readonly warehouseId: string;
  readonly status: string;
  readonly reason: {
    readonly code: string;
    readonly name: string;
    readonly restockable: boolean;
    readonly isDefect: boolean;
  };
  readonly customerComment: string | null;
  readonly customer: { readonly name: string; readonly email: string };
  readonly approvedAt: string;
  readonly receivedAt: string | null;
  readonly inspectedAt: string | null;
  readonly inspectedBy: { readonly name?: string; readonly userId?: string } | null;
  readonly inventoryDocumentId: string | null;
  readonly items: readonly ReceiptItem[];
  readonly version: number;
}

const CONDITION_OPTIONS = [
  { value: 'resellable', label: 'Revendible' },
  { value: 'damaged', label: 'Dañado' },
  { value: 'defective', label: 'Defectuoso' },
];

/**
 * Inspección de todos los ítems a la vez: una fila fija por ítem. Lo revendible va al stock por
 * defecto; un defecto, a cuarentena. Lo rechazado vuelve al cliente y pide una nota.
 */
export function inspectionFields(receipt: ReturnReceipt): FieldSpec[] {
  return [
    { name: 'receivedAt', label: 'Llegó el', kind: 'datetime', help: 'Vacío: ahora.' },
    {
      name: 'items',
      label: 'Ítems',
      kind: 'lines',
      required: true,
      fixedRows: true,
      help: 'Destino solo para lo aceptado; lo rechazado se devuelve al cliente y lleva una nota.',
      defaultValue: receipt.items.map((item) => ({
        itemId: item.id,
        condition: receipt.reason.isDefect ? 'defective' : 'resellable',
        accepted: true,
        destination: receipt.reason.isDefect ? 'quarantine' : 'stock',
      })),
      fields: [
        {
          name: 'itemId',
          label: 'Producto',
          kind: 'select',
          required: true,
          readOnly: true,
          options: receipt.items.map((item) => ({
            value: item.id,
            label: `${item.sku} × ${item.quantity}`,
          })),
        },
        { name: 'condition', label: 'Estado', kind: 'select', required: true, options: CONDITION_OPTIONS },
        { name: 'accepted', label: 'Aceptado', kind: 'checkbox' },
        {
          name: 'destination',
          label: 'Destino',
          kind: 'select',
          options: Object.entries(DESTINATION).map(([value, [label]]) => ({ value, label })),
        },
        { name: 'notes', label: 'Nota', maxLength: 500 },
      ],
    },
  ];
}

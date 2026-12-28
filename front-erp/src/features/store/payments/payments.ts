import type { FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

/** Estado del cobro en Culqi (no confundir con el estado de pago del pedido). */
export const CHARGE_STATUS: LabelMap = {
  pending: ['Pendiente', 'secondary'],
  requires_action: ['Esperando 3DS', 'warning'],
  paid: ['Cobrado', 'success'],
  partially_refunded: ['Devuelto en parte', 'warning'],
  refunded: ['Devuelto', 'outline'],
  failed: ['Fallido', 'destructive'],
  expired: ['Vencido', 'outline'],
  cancelled: ['Anulado', 'outline'],
  disputed: ['Contracargo', 'destructive'],
};

export const PAYMENT_METHOD: LabelMap = {
  card: ['Tarjeta'],
  yape: ['Yape'],
};

export const REFUND_STATUS: LabelMap = {
  pending: ['En proceso', 'secondary'],
  succeeded: ['Devuelto', 'success'],
  failed: ['Fallido', 'destructive'],
};

export const DISPUTE_STATUS: LabelMap = {
  open: ['Abierto', 'destructive'],
  evidence_submitted: ['Defensa presentada', 'warning'],
  won: ['Ganado', 'success'],
  lost: ['Perdido', 'outline'],
};

export const OPEN_DISPUTE = new Set(['open', 'evidence_submitted']);

export const RECONCILIATION_STATUS: LabelMap = {
  clean: ['Cuadra', 'success'],
  exceptions: ['Con diferencias', 'destructive'],
  reviewed: ['Revisado', 'default'],
};

/** Los diez controles de la conciliación diaria con Culqi. */
export const RECONCILIATION_CHECK: Readonly<Record<string, string>> = {
  charge_not_recorded: 'Cobro en Culqi sin registrar',
  charge_not_applied: 'Cobro sin aplicar al pedido',
  charge_amount_mismatch: 'Monto de cobro distinto',
  charge_missing_in_gateway: 'Cobro que Culqi no tiene',
  refund_not_recorded: 'Devolución en Culqi sin registrar',
  refund_amount_mismatch: 'Monto de devolución distinto',
  refund_status_mismatch: 'Estado de devolución distinto',
  refund_missing_in_gateway: 'Devolución que Culqi no tiene',
  refund_stuck: 'Devolución atascada',
  refund_failed: 'Devolución fallida',
};

export interface Refund {
  readonly id: string;
  readonly amountCents: number;
  readonly reason: string;
  readonly status: string;
  readonly providerRefundId: string | null;
  readonly requestedByType: string;
  readonly failureMessage: string | null;
  readonly processedAt: string | null;
  readonly createdAt: string;
}

export interface Dispute {
  readonly id: string;
  readonly amountCents: number;
  readonly reason: string | null;
  readonly providerDisputeId: string | null;
  readonly status: string;
  readonly evidenceDueAt: string | null;
  readonly evidence: { readonly notes?: string } | null;
  readonly openedAt: string;
  readonly resolvedAt: string | null;
}

export interface StorePayment {
  readonly id: string;
  readonly status: string;
  readonly method: string;
  readonly amountCents: number;
  readonly refundedCents: number;
  readonly refundableCents: number;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
  readonly installments: number | null;
  readonly paidAt: string | null;
  readonly stray: boolean;
  readonly providerChargeId: string | null;
  readonly providerFeeCents: number | null;
  readonly failureCode: string | null;
  readonly failureMessage: string | null;
  readonly attempts: readonly {
    readonly id: string;
    readonly method: string;
    readonly status: string;
    readonly chargeId: string | null;
    readonly errorCode: string | null;
    readonly message: string | null;
    readonly createdAt: string;
  }[];
  readonly refunds: readonly Refund[];
  readonly disputes: readonly Dispute[];
}

export interface OrderPayments {
  readonly payments: readonly StorePayment[];
}

export interface DisputeRow {
  readonly id: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly chargeId: string | null;
  readonly providerDisputeId: string | null;
  readonly amountCents: number;
  readonly reason: string | null;
  readonly status: string;
  readonly evidenceDueAt: string | null;
  readonly openedAt: string;
  readonly resolvedAt: string | null;
}

export interface Reconciliation {
  readonly date: string;
  readonly status: string;
  readonly summary: {
    readonly gatewayCharges: number;
    readonly gatewayChargesCents: number;
    readonly localCharges: number;
    readonly localChargesCents: number;
    readonly gatewayRefunds: number;
    readonly gatewayRefundsCents: number;
    readonly localRefunds: number;
    readonly localRefundsCents: number;
  };
  readonly exceptions: readonly {
    readonly check: string;
    readonly reference: string;
    readonly message: string;
    readonly amountCents: number | null;
    readonly paymentId: string | null;
    readonly chargeId: string | null;
  }[];
  readonly runs: number;
  readonly lastRunAt: string;
  readonly review: { readonly staffId: string; readonly notes: string | null; readonly at: string } | null;
  readonly version: number;
}

/** Devolución manual de dinero: hasta lo que queda por devolver; cancelar solo sin preparar. */
export function refundFields(refundableCents: number, canCancel: boolean): FieldSpec[] {
  return [
    {
      name: 'amountCents',
      label: 'Monto a devolver',
      kind: 'money',
      required: true,
      min: 1,
      max: refundableCents,
      defaultValue: refundableCents,
    },
    { name: 'reason', label: 'Motivo', kind: 'textarea', required: true, maxLength: 250 },
    ...(canCancel
      ? [
          {
            name: 'cancelOrder',
            label: 'Cancelar también el pedido',
            kind: 'checkbox',
            help: 'Solo con la devolución total: libera los cupones y el stock.',
          } satisfies FieldSpec,
        ]
      : []),
  ];
}

export function openDisputeFields(amountCents: number): FieldSpec[] {
  return [
    {
      name: 'amountCents',
      label: 'Monto objetado',
      kind: 'money',
      required: true,
      min: 1,
      max: amountCents,
      defaultValue: amountCents,
    },
    { name: 'reason', label: 'Motivo que informa Culqi', maxLength: 250 },
    { name: 'providerDisputeId', label: 'Id del contracargo en Culqi', maxLength: 80 },
    { name: 'evidenceDueAt', label: 'Plazo para la defensa', kind: 'datetime' },
  ];
}

export const EVIDENCE_FIELDS: FieldSpec[] = [
  {
    name: 'notes',
    label: 'Defensa presentada',
    kind: 'textarea',
    required: true,
    minLength: 3,
    maxLength: 4000,
    placeholder: 'Guía de entrega firmada, fotos del paquete, conversación con el cliente…',
  },
];

export const RESOLUTION_FIELDS: FieldSpec[] = [
  {
    name: 'outcome',
    label: 'Resultado',
    kind: 'select',
    required: true,
    options: [
      { value: 'won', label: 'Ganado: Culqi devuelve el monto' },
      { value: 'lost', label: 'Perdido: el monto queda devuelto al cliente' },
    ],
  },
];

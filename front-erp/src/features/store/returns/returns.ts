import type { LabelMap } from '@/lib/labels';

export const STORE_RETURN_STATUS: LabelMap = {
  requested: ['Por revisar', 'warning'],
  approved: ['Aprobada', 'default'],
  rejected: ['Rechazada', 'outline'],
  cancelled: ['Desistida', 'outline'],
  inspected: ['Inspeccionada', 'default'],
  rejected_after_inspection: ['Rechazada en la inspección', 'destructive'],
  resolved: ['Reembolsada', 'success'],
};

export const ITEM_CONDITION: LabelMap = {
  resellable: ['Revendible', 'success'],
  damaged: ['Dañado', 'warning'],
  defective: ['Defectuoso', 'destructive'],
};

export interface StoreReturnRow {
  readonly id: string;
  readonly number: number;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly status: string;
  readonly reasonName: string;
  readonly customerName: string;
  readonly email: string;
  readonly estimatedRefundCents: number;
  readonly approvedRefundCents: number | null;
  readonly createdAt: string;
}

export interface StoreReturnDetail {
  readonly id: string;
  readonly number: number;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly status: string;
  readonly reason: {
    readonly code: string;
    readonly name: string;
    readonly storePaysShipping: boolean;
    readonly restockable: boolean;
    readonly isDefect: boolean;
  };
  readonly comment: string | null;
  readonly items: readonly {
    readonly id: string;
    readonly sku: string;
    readonly productTitle: string;
    readonly variantTitle: string | null;
    readonly quantity: number;
    readonly refundCents: number;
    readonly condition: string | null;
    readonly accepted: boolean | null;
    readonly inspectionNotes: string | null;
  }[];
  readonly shippingRefundCents: number;
  readonly estimatedRefundCents: number;
  readonly approvedRefundCents: number | null;
  readonly rejectionReason: string | null;
  readonly receiptNumber: string | null;
  readonly approvedAt: string | null;
  readonly rejectedAt: string | null;
  readonly cancelledAt: string | null;
  readonly receivedAt: string | null;
  readonly inspectedAt: string | null;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
  readonly version: number;
  readonly customerName: string;
  readonly email: string;
  readonly refund: { readonly id: string; readonly status: string } | null;
}

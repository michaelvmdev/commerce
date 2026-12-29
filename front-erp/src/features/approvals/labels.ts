import type { RequestSummaryResponseDto } from '@/generated/erp/model';

export type ApprovalStatus = RequestSummaryResponseDto['status'];

export const STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  rejected: 'Rechazada',
  cancelled: 'Retirada',
};

export const STATUS_VARIANTS: Record<ApprovalStatus, 'warning' | 'success' | 'destructive' | 'secondary'> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'destructive',
  cancelled: 'secondary',
};

/** Tipos de documento que hoy piden aprobación (módulos del ERP y promociones de la tienda). */
export const DOCUMENT_TYPES: Record<string, string> = {
  purchase_order: 'Orden de compra',
  supplier_bank_account: 'Cuenta bancaria de proveedor',
  supplier_invoice: 'Factura de proveedor',
  payment_batch: 'Lote de pagos',
  inventory_adjustment: 'Ajuste de inventario',
  manual_journal_entry: 'Asiento manual',
  customer_credit: 'Línea de crédito',
  sales_discount: 'Descuento en cotización',
  sales_order_credit: 'Pedido retenido por crédito',
  ecommerce_promotion: 'Promoción de la tienda',
  write_off: 'Castigo de deuda',
};

export function documentTypeLabel(type: string): string {
  return DOCUMENT_TYPES[type] ?? type;
}

export const SYSTEM_LABELS: Record<RequestSummaryResponseDto['system'], string> = {
  erp: 'ERP',
  ecommerce: 'Tienda',
};

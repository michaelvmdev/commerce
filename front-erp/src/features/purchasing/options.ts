import type { FieldOption } from '@/components/action/fields';
import type { Warehouse } from '@/features/inventory/inventory';
import type { Page } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';
import type { OrderRow, SupplierRow } from './purchasing';

/** Proveedores activos (los 100 primeros) para elegir en una OC o una factura. */
export async function activeSuppliers(): Promise<readonly SupplierRow[]> {
  const page = await loadOr(
    () =>
      apiFetch<Page<SupplierRow>>(
        'erp',
        withQuery('/purchasing/suppliers', { status: 'active', pageSize: 100 }),
      ),
    null,
  );
  return page?.items ?? [];
}

export const supplierOptions = (suppliers: readonly SupplierRow[]): FieldOption[] =>
  suppliers.map((supplier) => ({
    value: supplier.id,
    label: `${supplier.legalName} · ${supplier.documentNumber}`,
  }));

/** Del exterior: con ID tributario extranjero, no domiciliados o de importación. */
export const isForeignSupplier = (supplier: SupplierRow): boolean =>
  supplier.documentType === 'foreign_tax_id' ||
  supplier.kind === 'non_domiciled' ||
  supplier.kind === 'import';

export async function activeWarehouseOptions(): Promise<FieldOption[]> {
  const warehouses = await loadOr(() => apiFetch<Warehouse[]>('erp', '/inventory/warehouses'), []);
  return warehouses
    .filter((warehouse) => warehouse.isActive)
    .map((warehouse) => ({ value: warehouse.id, label: `${warehouse.code} · ${warehouse.name}` }));
}

const INVOICEABLE = new Set(['approved', 'sent', 'partially_received', 'received', 'closed_short']);

/** OC que todavía se pueden facturar (las 100 más recientes). */
export async function invoiceableOrderOptions(): Promise<FieldOption[]> {
  const page = await loadOr(
    () => apiFetch<Page<OrderRow>>('erp', withQuery('/purchasing/orders', { pageSize: 100 })),
    null,
  );
  return (page?.items ?? [])
    .filter((order) => INVOICEABLE.has(order.status))
    .map((order) => ({ value: order.id, label: `${order.number} · ${order.supplier.legalName}` }));
}

import type { FieldOption } from '@/components/action/fields';
import { companyAccounts, operatingAccountOptions } from '@/features/treasury/options';
import { formatMoney } from '@/lib/format';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';

interface SupplierRow {
  readonly id: string;
  readonly legalName: string;
  readonly documentNumber: string;
  readonly kind: string;
}

interface OrderRow {
  readonly id: string;
  readonly number: string;
  readonly supplier: { readonly id: string; readonly legalName: string };
  readonly warehouse: { readonly code: string };
  readonly currency: string;
  readonly totalCents: number;
}

interface InvoiceRow {
  readonly id: string;
  readonly number: string;
  readonly supplier: { readonly legalName: string };
  readonly currency: string;
  readonly totalCents: number;
}

/** Estados de OC que el ERP acepta en un expediente. */
const ORDER_STATUSES = ['approved', 'sent', 'partially_received', 'received', 'closed_short'] as const;

const suppliersOf = (query: Record<string, string | number>) =>
  loadOr(
    async () =>
      (
        await apiFetch<Page<SupplierRow>>(
          'erp',
          withQuery('/purchasing/suppliers', { ...query, pageSize: 100 }),
        )
      ).items,
    [] as SupplierRow[],
  );

/**
 * Opciones de los formularios de un expediente, cada lista solo si el usuario puede leerla:
 * proveedores del exterior (tipo `import` o `non_domiciled`), sus OC importables, agentes de aduanas
 * (proveedores activos), facturas de proveedor vigentes y cuentas en soles para pagar la DAM.
 * Toma las 100 primeras de cada lista.
 */
export async function customsOptions(permissions: readonly string[]) {
  const purchasing = hasPermission(permissions, 'erp:purchasing.read');
  const [imports, nonDomiciled, agents, orderPages, invoices, accounts] = await Promise.all([
    purchasing ? suppliersOf({ kind: 'import', status: 'active' }) : [],
    purchasing ? suppliersOf({ kind: 'non_domiciled', status: 'active' }) : [],
    purchasing ? suppliersOf({ status: 'active' }) : [],
    purchasing
      ? Promise.all(
          ORDER_STATUSES.map((status) =>
            loadOr(
              async () =>
                (
                  await apiFetch<Page<OrderRow>>(
                    'erp',
                    withQuery('/purchasing/orders', { status, pageSize: 100 }),
                  )
                ).items,
              [] as OrderRow[],
            ),
          ),
        )
      : [],
    hasPermission(permissions, 'erp:payables.read')
      ? loadOr(
          async () =>
            (
              await apiFetch<Page<InvoiceRow>>(
                'erp',
                withQuery('/payables/invoices', { status: 'validated', pageSize: 100 }),
              )
            ).items,
          [] as InvoiceRow[],
        )
      : [],
    hasPermission(permissions, 'erp:treasury.read') ? companyAccounts() : [],
  ]);
  const foreign = [...imports, ...nonDomiciled];
  const foreignIds = new Set(foreign.map((supplier) => supplier.id));
  const supplierLabel = (supplier: SupplierRow) => `${supplier.legalName} · ${supplier.documentNumber}`;
  return {
    suppliers: foreign.map((supplier) => ({ value: supplier.id, label: supplierLabel(supplier) })),
    orders: orderPages
      .flat()
      .filter((order) => foreignIds.has(order.supplier.id))
      .map((order): FieldOption => ({
        value: order.id,
        label: `${order.number} · ${order.supplier.legalName} · ${order.warehouse.code} · ${formatMoney(order.totalCents, order.currency)}`,
      })),
    agents: agents.map((supplier) => ({ value: supplier.id, label: supplierLabel(supplier) })),
    invoices: invoices.map((invoice): FieldOption => ({
      value: invoice.id,
      label: `${invoice.number} · ${invoice.supplier.legalName} · ${formatMoney(invoice.totalCents, invoice.currency)}`,
    })),
    accounts: operatingAccountOptions(accounts, { penOnly: true }),
  };
}

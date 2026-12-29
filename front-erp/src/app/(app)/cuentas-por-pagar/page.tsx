import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { RegisterInvoiceActions } from '@/features/payables/invoice-actions';
import {
  APPROVAL_STATE,
  INVOICE_STATUS,
  type InvoiceRow,
  MATCH_STATUS,
  PAYMENT_FORM,
} from '@/features/payables/payables';
import {
  activeSuppliers,
  invoiceableOrderOptions,
  isForeignSupplier,
  supplierOptions,
} from '@/features/purchasing/options';
import { formatDate, formatMoney } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Facturas de proveedor' };

export default async function SupplierInvoicesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:payables.read');
  const query = listQuery('/cuentas-por-pagar', await searchParams, [
    'q',
    'status',
    'matchStatus',
    'from',
    'to',
  ]);
  const { values } = query;
  const canWrite = hasPermission(user.permissions, 'erp:payables.write');
  const canSeeOrders = hasPermission(user.permissions, 'erp:purchasing.read');
  const [result, orders, suppliers] = await Promise.all([
    apiFetch<Page<InvoiceRow>>(
      'erp',
      withQuery('/payables/invoices', {
        q: values.q,
        status: oneOf(values.status, Object.keys(INVOICE_STATUS)),
        matchStatus: oneOf(values.matchStatus, Object.keys(MATCH_STATUS)),
        from: values.from,
        to: values.to,
        page: query.page,
        pageSize: 25,
      }),
    ),
    canWrite && canSeeOrders ? invoiceableOrderOptions() : [],
    canWrite && canSeeOrders ? activeSuppliers() : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Facturas de proveedor"
        description="Facturas desde su XML cruzadas con la OC y la recepción; las excepciones y los gastos sin OC se aprueban antes de pagarse."
        actions={
          canWrite && (
            <RegisterInvoiceActions
              orders={orders}
              foreignSuppliers={supplierOptions(suppliers.filter(isForeignSupplier))}
            />
          )
        }
      />
      <QueryForm
        path="/cuentas-por-pagar"
        fields={[
          { name: 'q', label: 'Buscar', placeholder: 'F001-123 o proveedor' },
          { name: 'from', label: 'Emitida desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
        keep={{ status: values.status, matchStatus: values.matchStatus }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(INVOICE_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <FilterChips
        label="Match"
        options={optionsOf(MATCH_STATUS)}
        current={values.matchStatus}
        href={(matchStatus) => query.href({ matchStatus })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay facturas con estos filtros."
        columns={[
          {
            header: 'Factura',
            cell: (row) => (
              <Link
                href={`/cuentas-por-pagar/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.number}
              </Link>
            ),
          },
          {
            header: 'Proveedor',
            cell: (row) => (
              <div className="grid">
                <span>{row.supplier.legalName}</span>
                <span className="text-xs text-muted-foreground">{row.supplier.documentNumber}</span>
              </div>
            ),
          },
          { header: 'OC', cell: (row) => row.purchaseOrder?.number ?? '—' },
          { header: 'Emisión', cell: (row) => formatDate(row.issueDate) },
          { header: 'Forma', cell: (row) => labelOf(PAYMENT_FORM, row.paymentForm) },
          {
            header: 'Estado',
            cell: (row) => (
              <span className="flex flex-wrap gap-1">
                <StatusBadge map={INVOICE_STATUS} value={row.status} />
                <StatusBadge map={MATCH_STATUS} value={row.matchStatus} />
                {row.approval && <StatusBadge map={APPROVAL_STATE} value={row.approval} />}
              </span>
            ),
          },
          { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents, row.currency) },
          {
            header: 'Neto a pagar',
            align: 'right',
            cell: (row) => formatMoney(row.netToPayCents, row.currency),
          },
        ]}
      />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}

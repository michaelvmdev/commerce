import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { PAYMENT_MEDIUM, PAYMENT_STATUS, type PaymentRow } from '@/features/treasury/treasury';
import { formatDate, formatMoney } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Pagos a proveedores' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (value: string | undefined) => (value !== undefined && DATE.test(value) ? value : undefined);

export default async function SupplierPaymentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:treasury.read');
  const query = listQuery('/tesoreria/pagos', await searchParams, ['status', 'from', 'to']);
  const { values } = query;
  const result = await apiFetch<Page<PaymentRow>>(
    'erp',
    withQuery('/treasury/payments', {
      status: oneOf(values.status, Object.keys(PAYMENT_STATUS)),
      from: dateOf(values.from),
      to: dateOf(values.to),
      page: query.page,
      pageSize: 50,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Pagos a proveedores"
        description="Cada pago de un lote, con su número de operación; pasa a conciliado cuando aparece en el extracto."
      />
      <QueryForm
        path="/tesoreria/pagos"
        fields={[
          { name: 'from', label: 'Pagado desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(PAYMENT_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay pagos con estos filtros."
        columns={[
          { header: 'Pago', cell: (row) => <span className="font-medium">{row.number}</span> },
          {
            header: 'Lote',
            cell: (row) =>
              row.batch ? (
                <Link
                  href={`/tesoreria/lotes/${row.batch.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {row.batch.number}
                </Link>
              ) : (
                '—'
              ),
          },
          { header: 'Proveedor', cell: (row) => row.supplier.legalName },
          { header: 'Fecha', cell: (row) => (row.paymentDate ? formatDate(row.paymentDate) : '—') },
          {
            header: 'Medio',
            cell: (row) =>
              row.medium
                ? `${labelOf(PAYMENT_MEDIUM, row.medium)}${row.operationNumber ? ` · ${row.operationNumber}` : ''}`
                : '—',
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={PAYMENT_STATUS} value={row.status} /> },
          { header: 'Monto', align: 'right', cell: (row) => formatMoney(row.amountCents, row.currency) },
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

import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { BILLING_STATUS } from '@/features/billing/labels';
import type { InvoiceRow } from '@/features/billing/types';
import { DOC_TYPE } from '@/features/sales/labels';
import { formatDate, formatMoney } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Comprobantes' };

const STATUSES = Object.keys(BILLING_STATUS).filter((status) => status !== 'draft');

export default async function InvoicesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:billing.read');
  const query = listQuery('/facturacion', await searchParams, ['q', 'docType', 'status', 'from', 'to']);
  const { values } = query;
  const result = await apiFetch<Page<InvoiceRow>>(
    'erp',
    withQuery('/billing/invoices', {
      q: values.q,
      docType: oneOf(values.docType, Object.keys(DOC_TYPE)),
      status: oneOf(values.status, STATUSES),
      from: values.from,
      to: values.to,
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Comprobantes"
        description="Boletas, facturas y notas de crédito electrónicas y su estado ante SUNAT."
      />
      <QueryForm
        path="/facturacion"
        fields={[
          { name: 'q', label: 'Buscar', placeholder: 'B001-123, cliente o documento' },
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
        keep={{ docType: values.docType, status: values.status }}
      />
      <FilterChips
        label="Tipo"
        options={optionsOf(DOC_TYPE)}
        current={values.docType}
        href={(docType) => query.href({ docType })}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(BILLING_STATUS).filter((option) => option.value !== 'draft')}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay comprobantes con estos filtros."
        columns={[
          {
            header: 'Comprobante',
            cell: (row) => (
              <Link
                href={`/facturacion/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {labelOf(DOC_TYPE, row.docType)} {row.fullNumber}
              </Link>
            ),
          },
          { header: 'Emisión', cell: (row) => formatDate(row.issueDate) },
          {
            header: 'Cliente',
            cell: (row) => (
              <div>
                <div>{row.customerName}</div>
                <div className="text-xs text-muted-foreground">{row.customerDocument}</div>
              </div>
            ),
          },
          {
            header: 'Pedido',
            cell: (row) =>
              row.salesOrder === null ? (
                (row.reference ?? '—')
              ) : (
                <Link href={`/ventas/${row.salesOrder.id}`} className="underline-offset-4 hover:underline">
                  {row.salesOrder.number}
                </Link>
              ),
          },
          {
            header: 'Total',
            align: 'right',
            cell: (row) => <span className="tabular-nums">{formatMoney(row.totalCents, row.currency)}</span>,
          },
          {
            header: 'SUNAT',
            cell: (row) => (
              <div className="grid gap-1">
                <StatusBadge map={BILLING_STATUS} value={row.status} />
                {row.lastError !== null && (
                  <span className="max-w-56 truncate text-xs text-destructive" title={row.lastError}>
                    {row.lastError}
                  </span>
                )}
              </div>
            ),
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

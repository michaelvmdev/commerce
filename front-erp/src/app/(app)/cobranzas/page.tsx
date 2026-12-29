import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  AGING_BUCKETS,
  type AgingReport,
  CUSTOMER_RECEIVABLE_STATUS,
  type CustomerReceivableRow,
} from '@/features/receivables/receivables';
import { formatDate, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cartera B2B' };

const STATUSES = ['open', 'partially_paid', 'paid', 'overdue'];

export default async function CustomerReceivablesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:receivables.read');
  const query = listQuery('/cobranzas', await searchParams, ['q', 'status', 'customerId']);
  const { values } = query;
  const [aging, result] = await Promise.all([
    apiFetch<AgingReport>('erp', '/receivables/b2b-aging'),
    apiFetch<Page<CustomerReceivableRow>>(
      'erp',
      withQuery('/receivables/b2b', {
        q: values.q,
        status: oneOf(values.status, STATUSES),
        customerId: values.customerId,
        page: query.page,
        pageSize: 50,
      }),
    ),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cartera B2B"
        description="Facturas al crédito de los clientes de venta directa con su saldo; la cobranza corre sola cada mañana."
      />
      <Section title={`Antigüedad al ${formatDate(aging.date)}`}>
        <RecordTable
          rows={aging.customers}
          rowKey={(row) => row.customerId}
          empty="Ningún cliente debe nada."
          columns={[
            {
              header: 'Cliente',
              cell: (row) => (
                <Link
                  href={query.href({ customerId: row.customerId })}
                  className="underline-offset-4 hover:underline"
                >
                  {row.customerName}
                  <span className="block text-xs text-muted-foreground">{row.documentNumber}</span>
                </Link>
              ),
            },
            ...AGING_BUCKETS.map(([key, header]) => ({
              header,
              align: 'right' as const,
              cell: (row: AgingReport['customers'][number]) => (row[key] > 0 ? formatMoney(row[key]) : '—'),
            })),
            {
              header: 'Total',
              align: 'right',
              cell: (row) => <span className="font-medium">{formatMoney(row.totalCents)}</span>,
            },
          ]}
        />
        {aging.customers.length > 1 && (
          <p className="text-right text-sm font-medium">
            {AGING_BUCKETS.map(([key, header]) => `${header}: ${formatMoney(aging.totals[key])}`).join(' · ')}{' '}
            · Total {formatMoney(aging.totals.totalCents)}
          </p>
        )}
      </Section>
      <QueryForm
        path="/cobranzas"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Factura, pedido, razón social o RUC' }]}
        values={values}
        keep={{ status: values.status, customerId: values.customerId }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(CUSTOMER_RECEIVABLE_STATUS).filter((option) => STATUSES.includes(option.value))}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      {values.customerId && (
        <p className="text-sm">
          Solo un cliente ·{' '}
          <Link href={query.href({ customerId: undefined })} className="underline">
            ver todos
          </Link>
        </p>
      )}
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay cuentas por cobrar con estos filtros."
        columns={[
          {
            header: 'Factura',
            cell: (row) => (
              <Link href={`/cobranzas/${row.id}`} className="font-medium underline-offset-4 hover:underline">
                {row.invoiceNumber}
              </Link>
            ),
          },
          {
            header: 'Cliente',
            cell: (row) => (
              <div className="grid">
                <span>{row.customer.name}</span>
                <span className="text-xs text-muted-foreground">{row.customer.documentNumber}</span>
              </div>
            ),
          },
          { header: 'Pedido', cell: (row) => row.salesOrderNumber ?? '—' },
          { header: 'Emisión', cell: (row) => formatDate(row.issueDate) },
          {
            header: 'Vence',
            cell: (row) => (
              <div className="grid">
                <span>{formatDate(row.dueDate)}</span>
                {row.daysOverdue > 0 && (
                  <span className="text-xs text-destructive">{row.daysOverdue} días vencida</span>
                )}
              </div>
            ),
          },
          {
            header: 'Estado',
            cell: (row) => <StatusBadge map={CUSTOMER_RECEIVABLE_STATUS} value={row.status} />,
          },
          { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents, row.currency) },
          {
            header: 'Saldo',
            align: 'right',
            cell: (row) => <span className="font-medium">{formatMoney(row.balanceCents, row.currency)}</span>,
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

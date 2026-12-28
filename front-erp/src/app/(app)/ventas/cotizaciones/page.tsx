import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { QUOTE_STATUS, type QuoteRow } from '@/features/sales/b2b';
import { formatDate, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cotizaciones' };

export default async function QuotesPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  await requirePermission('erp:sales.read');
  const query = listQuery('/ventas/cotizaciones', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<QuoteRow>>(
    'erp',
    withQuery('/sales/quotes', {
      q: values.q,
      status: oneOf(values.status, Object.keys(QUOTE_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cotizaciones"
        description="Se crean desde la ficha del cliente; al aceptarlas se vuelven pedido de venta directa."
      />
      <QueryForm
        path="/ventas/cotizaciones"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Número, RUC o cliente' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(QUOTE_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay cotizaciones con estos filtros."
        columns={[
          {
            header: 'Cotización',
            cell: (row) => (
              <Link
                href={`/ventas/cotizaciones/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.number}
              </Link>
            ),
          },
          {
            header: 'Cliente',
            cell: (row) => (
              <Link
                href={`/ventas/clientes/${row.customerId}`}
                className="underline-offset-4 hover:underline"
              >
                {row.customerName}
              </Link>
            ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={QUOTE_STATUS} value={row.status} /> },
          { header: 'Válida hasta', cell: (row) => formatDate(row.validUntil) },
          { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents) },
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

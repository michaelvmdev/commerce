import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { PSP_STATUS, type PspReceivableRow } from '@/features/receivables/receivables';
import { formatDateTime, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cobros con tarjeta' };

const SHOW = [{ value: 'true', label: 'Con saldo' }];

export default async function PspReceivablesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:receivables.read');
  const query = listQuery('/cobranzas/culqi', await searchParams, ['q', 'status', 'outstanding']);
  const { values } = query;
  const result = await apiFetch<Page<PspReceivableRow>>(
    'erp',
    withQuery('/receivables', {
      q: values.q,
      status: oneOf(values.status, Object.keys(PSP_STATUS)),
      outstanding: oneOf(values.outstanding, ['true']),
      page: query.page,
      pageSize: 50,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cobros con tarjeta"
        description="Lo que Culqi y los marketplaces deben a la empresa por cada cargo: baja con los reembolsos y se paga con la liquidación."
      />
      <QueryForm
        path="/cobranzas/culqi"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Cargo, pedido o cliente' }]}
        values={values}
        keep={{ status: values.status, outstanding: values.outstanding }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(PSP_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <FilterChips
        label="Mostrar"
        options={SHOW}
        current={values.outstanding}
        href={(outstanding) => query.href({ outstanding })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay cobros con estos filtros."
        columns={[
          {
            header: 'Cargo',
            cell: (row) => (
              <Link
                href={`/cobranzas/culqi/${row.id}`}
                className="font-mono text-xs underline-offset-4 hover:underline"
              >
                {row.chargeId}
              </Link>
            ),
          },
          {
            header: 'Pedido',
            cell: (row) =>
              row.salesOrderId ? (
                <Link href={`/ventas/${row.salesOrderId}`} className="underline-offset-4 hover:underline">
                  {row.salesOrderNumber ?? 'Ver'}
                </Link>
              ) : (
                '—'
              ),
          },
          { header: 'Cliente', cell: (row) => row.customerName ?? '—' },
          { header: 'Cobrado', cell: (row) => formatDateTime(row.chargedAt) },
          { header: 'Estado', cell: (row) => <StatusBadge map={PSP_STATUS} value={row.status} /> },
          { header: 'Cargo', align: 'right', cell: (row) => formatMoney(row.totalCents, row.currency) },
          {
            header: 'Devuelto',
            align: 'right',
            cell: (row) => (row.creditedCents > 0 ? formatMoney(row.creditedCents, row.currency) : '—'),
          },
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

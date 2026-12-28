import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DISPUTE_STATUS, type DisputeRow } from '@/features/store/payments/payments';
import { formatDateTime, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Contracargos' };

export default async function DisputesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('ecommerce:orders.read');
  const query = listQuery('/tienda/contracargos', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<DisputeRow>>(
    'store',
    withQuery('/backoffice/disputes', {
      q: values.q,
      status: oneOf(values.status, Object.keys(DISPUTE_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contracargos"
        description="Cargos que el cliente desconoció ante su banco: los abiertos primero, por el plazo de la defensa. Se gestionan desde el pedido."
      />
      <QueryForm
        path="/tienda/contracargos"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Pedido, cargo o contracargo' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(DISPUTE_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay contracargos con estos filtros."
        columns={[
          {
            header: 'Pedido',
            cell: (row) => (
              <Link
                href={`/tienda/pedidos/${row.orderId}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                #{row.orderNumber}
              </Link>
            ),
          },
          {
            header: 'Motivo',
            cell: (row) => (
              <div>
                <div>{row.reason ?? 'Sin motivo informado'}</div>
                <div className="text-xs text-muted-foreground">
                  {[row.providerDisputeId, row.chargeId].filter(Boolean).join(' · ')}
                </div>
              </div>
            ),
          },
          { header: 'Abierto', cell: (row) => formatDateTime(row.openedAt) },
          {
            header: 'Plazo de defensa',
            cell: (row) => (row.evidenceDueAt ? formatDateTime(row.evidenceDueAt) : '—'),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={DISPUTE_STATUS} value={row.status} /> },
          {
            header: 'Monto',
            align: 'right',
            cell: (row) => <span className="tabular-nums">{formatMoney(row.amountCents)}</span>,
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

import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { SETTLEMENT_FIELDS, SETTLEMENT_STATUS, type SettlementRow } from '@/features/receivables/receivables';
import { formatDate, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Liquidaciones' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (value: string | undefined) => (value !== undefined && DATE.test(value) ? value : undefined);

export default async function SettlementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:receivables.read');
  const query = listQuery('/cobranzas/liquidaciones', await searchParams, ['status', 'from', 'to']);
  const { values } = query;
  const canReconcile = hasPermission(user.permissions, 'erp:treasury.reconcile');
  const result = await apiFetch<Page<SettlementRow>>(
    'erp',
    withQuery('/receivables/settlements', {
      status: oneOf(values.status, Object.keys(SETTLEMENT_STATUS)),
      from: dateOf(values.from),
      to: dateOf(values.to),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Liquidaciones"
        description="Reportes de Culqi y de los marketplaces cruzados fila por fila con los cobros; luego se registra el depósito."
        actions={
          canReconcile && (
            <ActionButton
              label="Registrar liquidación"
              title="Nueva liquidación"
              description="Copia cada fila del reporte: cargos, reembolsos y contracargos con su comisión."
              request={{ api: 'erp', path: '/receivables/settlements' }}
              fields={SETTLEMENT_FIELDS}
              redirect="/cobranzas/liquidaciones/{id}"
              success="Liquidación registrada"
            />
          )
        }
      />
      <QueryForm
        path="/cobranzas/liquidaciones"
        fields={[
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(SETTLEMENT_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay liquidaciones con estos filtros."
        columns={[
          {
            header: 'Liquidación',
            cell: (row) => (
              <Link
                href={`/cobranzas/liquidaciones/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.externalId}
              </Link>
            ),
          },
          { header: 'Proveedor', cell: (row) => row.provider },
          { header: 'Fecha', cell: (row) => formatDate(row.settlementDate) },
          {
            header: 'Filas',
            align: 'right',
            cell: (row) =>
              row.unmatchedItems > 0 ? `${row.items} (${row.unmatchedItems} sin cruzar)` : row.items,
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={SETTLEMENT_STATUS} value={row.status} /> },
          { header: 'Bruto', align: 'right', cell: (row) => formatMoney(row.grossCents, row.currency) },
          {
            header: 'Comisiones',
            align: 'right',
            cell: (row) => formatMoney(row.feesCents + row.feesTaxCents, row.currency),
          },
          {
            header: 'Neto',
            align: 'right',
            cell: (row) => <span className="font-medium">{formatMoney(row.netCents, row.currency)}</span>,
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

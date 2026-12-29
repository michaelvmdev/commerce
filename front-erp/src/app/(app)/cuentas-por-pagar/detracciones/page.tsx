import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DEPOSIT_FIELDS, DETRACTION_STATUS, type DetractionRow } from '@/features/payables/payables';
import { formatDate, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Detracciones' };

export default async function DetractionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:payables.read');
  const query = listQuery('/cuentas-por-pagar/detracciones', await searchParams, ['status']);
  const { values } = query;
  const canWrite = hasPermission(user.permissions, 'erp:payables.write');
  const result = await apiFetch<Page<DetractionRow>>(
    'erp',
    withQuery('/payables/detractions', {
      status: oneOf(values.status, Object.keys(DETRACTION_STATUS)),
      page: query.page,
      pageSize: 50,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Detracciones"
        description="Montos que se depositan en la cuenta del Banco de la Nación del proveedor (SPOT); las que vencen antes, primero."
      />
      <FilterChips
        label="Estado"
        options={optionsOf(DETRACTION_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay detracciones con estos filtros."
        columns={[
          {
            header: 'Factura',
            cell: (row) => (
              <Link
                href={`/cuentas-por-pagar/${row.invoice.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.invoice.number}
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
          { header: 'Código', cell: (row) => `${row.code} · ${row.ratePercent} %` },
          { header: 'Base', align: 'right', cell: (row) => formatMoney(row.baseAmountCents) },
          { header: 'Monto', align: 'right', cell: (row) => formatMoney(row.amountCents) },
          { header: 'Vence', cell: (row) => formatDate(row.dueDate) },
          {
            header: 'Estado',
            cell: (row) => (
              <div className="grid gap-1">
                <StatusBadge map={DETRACTION_STATUS} value={row.status} />
                {row.depositedAt && (
                  <span className="text-xs text-muted-foreground">
                    {formatDate(row.depositedAt)} · {row.certificateNumber}
                  </span>
                )}
              </div>
            ),
          },
          {
            header: '',
            cell: (row) =>
              canWrite &&
              row.status !== 'deposited' && (
                <ActionButton
                  label="Registrar depósito"
                  variant="outline"
                  size="sm"
                  title={`Depósito de la detracción de ${row.invoice.number}`}
                  description={`${formatMoney(row.amountCents)} a la cuenta ${row.depositAccount ?? 'de detracciones del proveedor'}.`}
                  request={{
                    api: 'erp',
                    path: `/payables/detractions/${row.id}/deposit`,
                    body: { version: row.invoice.version },
                  }}
                  fields={DEPOSIT_FIELDS}
                  success="Depósito registrado"
                />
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

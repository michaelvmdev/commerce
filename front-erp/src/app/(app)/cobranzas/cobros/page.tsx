import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { b2bCustomerOptions } from '@/features/receivables/options';
import {
  RECEIPT_MEDIUM,
  RECEIPT_STATUS,
  type ReceiptRow,
  receiptFields,
} from '@/features/receivables/receivables';
import { companyAccounts, operatingAccountOptions } from '@/features/treasury/options';
import { formatDate, formatMoney, limaToday } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cobros' };

export default async function ReceiptsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:receivables.read');
  const query = listQuery('/cobranzas/cobros', await searchParams, ['q', 'status']);
  const { values } = query;
  const canCollect = hasPermission(user.permissions, 'erp:receivables.collect');
  const [result, customers, accounts] = await Promise.all([
    apiFetch<Page<ReceiptRow>>(
      'erp',
      withQuery('/receivables/receipts', {
        q: values.q,
        status: oneOf(values.status, Object.keys(RECEIPT_STATUS)),
        page: query.page,
        pageSize: 50,
      }),
    ),
    canCollect ? b2bCustomerOptions() : [],
    canCollect ? companyAccounts() : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cobros"
        description="Dinero recibido de los clientes B2B; se aplica a sus cuotas, las más antiguas primero."
        actions={
          canCollect && (
            <ActionButton
              label="Registrar cobro"
              title="Nuevo cobro"
              description="Sin cliente queda por identificar; el efectivo respeta el umbral de bancarización."
              request={{ api: 'erp', path: '/receivables/receipts' }}
              fields={receiptFields(
                customers,
                operatingAccountOptions(accounts, { penOnly: true }),
                limaToday(),
              )}
              redirect="/cobranzas/cobros/{id}"
              success="Cobro registrado"
            />
          )
        }
      />
      <QueryForm
        path="/cobranzas/cobros"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'COB-, operación o cliente' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(RECEIPT_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay cobros con estos filtros."
        columns={[
          {
            header: 'Cobro',
            cell: (row) => (
              <Link
                href={`/cobranzas/cobros/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.number}
              </Link>
            ),
          },
          {
            header: 'Cliente',
            cell: (row) =>
              row.customer ? (
                row.customer.name
              ) : (
                <span className="text-muted-foreground">Sin identificar</span>
              ),
          },
          { header: 'Fecha', cell: (row) => formatDate(row.receiptDate) },
          {
            header: 'Medio',
            cell: (row) =>
              `${labelOf(RECEIPT_MEDIUM, row.medium)}${row.operationNumber ? ` · ${row.operationNumber}` : ''}`,
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={RECEIPT_STATUS} value={row.status} /> },
          { header: 'Monto', align: 'right', cell: (row) => formatMoney(row.amountCents) },
          {
            header: 'Disponible',
            align: 'right',
            cell: (row) => (row.availableCents > 0 ? formatMoney(row.availableCents) : '—'),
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

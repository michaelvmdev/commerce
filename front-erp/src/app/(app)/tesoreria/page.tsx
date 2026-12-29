import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  companyAccounts,
  operatingAccountOptions,
  payableInstallmentOptions,
} from '@/features/treasury/options';
import { BATCH_STATUS, type BatchRow, batchFields } from '@/features/treasury/treasury';
import { formatDate, formatMoney, limaToday } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Lotes de pago' };

export default async function PaymentBatchesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:treasury.read');
  const query = listQuery('/tesoreria', await searchParams, ['status']);
  const { values } = query;
  const canPrepare = hasPermission(user.permissions, 'erp:treasury.prepare_payments');
  const [result, accounts, installments] = await Promise.all([
    apiFetch<Page<BatchRow>>(
      'erp',
      withQuery('/treasury/batches', {
        status: oneOf(values.status, Object.keys(BATCH_STATUS)),
        page: query.page,
        pageSize: 25,
      }),
    ),
    canPrepare ? companyAccounts() : [],
    canPrepare ? payableInstallmentOptions() : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Lotes de pago"
        description="Pagos a proveedores con control dual: los prepara tesorería y los aprueba otra persona con 2FA."
        actions={
          canPrepare && (
            <ActionButton
              label="Nuevo lote"
              title="Nuevo lote de pagos"
              description="Un pago por proveedor a su cuenta verificada; las cuotas quedan reservadas."
              request={{ api: 'erp', path: '/treasury/batches' }}
              fields={batchFields(operatingAccountOptions(accounts), installments, limaToday())}
              redirect="/tesoreria/lotes/{id}"
              success="Lote preparado"
            />
          )
        }
      />
      <FilterChips
        label="Estado"
        options={optionsOf(BATCH_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay lotes con estos filtros."
        columns={[
          {
            header: 'Lote',
            cell: (row) => (
              <Link
                href={`/tesoreria/lotes/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.number}
              </Link>
            ),
          },
          {
            header: 'Cuenta de origen',
            cell: (row) =>
              row.sourceAccount ? `${row.sourceAccount.bankName} ${row.sourceAccount.accountNumber}` : '—',
          },
          { header: 'Programado', cell: (row) => formatDate(row.scheduledDate) },
          { header: 'Pagos', align: 'right', cell: (row) => row.payments },
          { header: 'Estado', cell: (row) => <StatusBadge map={BATCH_STATUS} value={row.status} /> },
          { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents, row.currency) },
          { header: 'Preparó', cell: (row) => row.preparedBy?.name ?? '—' },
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

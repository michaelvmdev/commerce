import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { Badge } from '@commerce/ui/components/badge';
import { companyAccounts } from '@/features/treasury/options';
import { type StatementRow, accountLabel, statementFields } from '@/features/treasury/treasury';
import { formatDate, formatMoney } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Extractos bancarios' };

export default async function StatementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:treasury.read');
  const query = listQuery('/tesoreria/extractos', await searchParams, ['bankAccountId']);
  const { values } = query;
  const canReconcile = hasPermission(user.permissions, 'erp:treasury.reconcile');
  const accounts = await companyAccounts();
  const bankAccountId = oneOf(
    values.bankAccountId,
    accounts.map((account) => account.id),
  );
  const active = accounts.filter((item) => item.isActive);
  const account =
    accounts.find((item) => item.id === bankAccountId) ?? (active.length === 1 ? (active[0] ?? null) : null);
  const result = await apiFetch<Page<StatementRow>>(
    'erp',
    withQuery('/treasury/statements', { bankAccountId, page: query.page, pageSize: 25 }),
  );
  const last =
    account === null ? null : (result.items.find((item) => item.bankAccountId === account.id) ?? null);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Extractos bancarios"
        description="Movimientos del banco en orden por cuenta, cruzados con los pagos, liquidaciones, detracciones y DAM registrados."
        actions={
          canReconcile &&
          account !== null &&
          account.isActive && (
            <ActionButton
              label="Importar extracto"
              title={`Extracto de ${accountLabel(account)}`}
              description="Al guardarlo se cruza solo lo que no deja dudas."
              request={{ api: 'erp', path: `/treasury/bank-accounts/${account.id}/statements` }}
              fields={statementFields(last?.periodTo ?? null)}
              redirect="/tesoreria/extractos/{id}"
              success="Extracto importado"
            />
          )
        }
      />
      <FilterChips
        label="Cuenta"
        options={accounts.map((item) => ({ value: item.id, label: accountLabel(item) }))}
        current={bankAccountId}
        href={(id) => query.href({ bankAccountId: id })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay extractos."
        columns={[
          {
            header: 'Periodo',
            cell: (row) => (
              <Link
                href={`/tesoreria/extractos/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {formatDate(row.periodFrom)} – {formatDate(row.periodTo)}
              </Link>
            ),
          },
          { header: 'Cuenta', cell: (row) => accountLabel(row) },
          {
            header: 'Saldo inicial',
            align: 'right',
            cell: (row) => formatMoney(row.openingBalanceCents, row.currency),
          },
          {
            header: 'Saldo final',
            align: 'right',
            cell: (row) => formatMoney(row.closingBalanceCents, row.currency),
          },
          {
            header: 'Líneas',
            align: 'right',
            cell: (row) => `${row.reconciledLines} de ${row.lines}`,
          },
          {
            header: 'Por conciliar',
            cell: (row) =>
              row.pendingLines === 0 ? (
                <Badge variant="secondary">Conciliado</Badge>
              ) : (
                <span className="text-sm">
                  {row.pendingLines} · {formatMoney(row.pendingAmountCents, row.currency)}
                </span>
              ),
          },
          { header: 'Importó', cell: (row) => row.importedBy ?? '—' },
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

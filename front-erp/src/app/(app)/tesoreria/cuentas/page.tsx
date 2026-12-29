import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { companyAccounts } from '@/features/treasury/options';
import { ACCOUNT_KIND, bankAccountFields, statementFields } from '@/features/treasury/treasury';
import { hasPermission } from '@/lib/permissions';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Cuentas bancarias' };

const ACTIVE = { true: ['Activa', 'success'], false: ['Inactiva', 'outline'] } as const;

export default async function CompanyBankAccountsPage() {
  const user = await requirePermission('erp:treasury.read');
  const canManage = hasPermission(user.permissions, 'erp:settings.manage');
  const canReconcile = hasPermission(user.permissions, 'erp:treasury.reconcile');
  const accounts = await companyAccounts();

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cuentas bancarias"
        description="Cuentas de la empresa: de ellas salen los pagos y a ellas llegan los cobros, las liquidaciones y los extractos."
        actions={
          canManage && (
            <ActionButton
              label="Nueva cuenta"
              title="Nueva cuenta bancaria"
              description="El número, el tipo y la moneda no cambian después."
              request={{ api: 'erp', path: '/treasury/bank-accounts' }}
              fields={bankAccountFields()}
              success="Cuenta creada"
            />
          )
        }
      />
      <RecordTable
        rows={accounts}
        rowKey={(account) => account.id}
        empty="Todavía no hay cuentas."
        columns={[
          {
            header: 'Cuenta',
            cell: (account) => (
              <div className="grid">
                <span className="font-medium">
                  {account.bankName} {account.currency} {account.accountNumber}
                </span>
                {account.cci && <span className="text-xs text-muted-foreground">CCI {account.cci}</span>}
              </div>
            ),
          },
          { header: 'Tipo', cell: (account) => <StatusBadge map={ACCOUNT_KIND} value={account.kind} /> },
          { header: 'Cuenta contable', cell: (account) => account.accountingAccount ?? '—' },
          { header: 'Lotes', align: 'right', cell: (account) => account.sourceOfBatches },
          {
            header: 'Estado',
            cell: (account) => <StatusBadge map={ACTIVE} value={String(account.isActive)} />,
          },
          {
            header: '',
            cell: (account) => (
              <div className="flex flex-wrap justify-end gap-2">
                <Link
                  href={`/tesoreria/extractos?bankAccountId=${account.id}`}
                  className="self-center text-sm underline-offset-4 hover:underline"
                >
                  Extractos
                </Link>
                {canReconcile && account.isActive && (
                  <ActionButton
                    label="Importar extracto"
                    size="sm"
                    title={`Extracto de ${account.bankName} ${account.accountNumber}`}
                    description="Montos en la moneda de la cuenta; al guardarlo se cruza solo lo que no deja dudas."
                    request={{ api: 'erp', path: `/treasury/bank-accounts/${account.id}/statements` }}
                    fields={statementFields(null)}
                    redirect="/tesoreria/extractos/{id}"
                    success="Extracto importado"
                  />
                )}
                {canManage && (
                  <ActionButton
                    label="Editar"
                    size="sm"
                    variant="outline"
                    title={`Editar ${account.bankName} ${account.accountNumber}`}
                    request={{ api: 'erp', method: 'PUT', path: `/treasury/bank-accounts/${account.id}` }}
                    fields={bankAccountFields(account)}
                    success="Cuenta actualizada"
                  />
                )}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

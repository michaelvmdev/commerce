import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { type AccountRow, NATURE, accountFields, setupTabs } from '@/features/accounting/accounting';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Plan de cuentas' };

const requirements = (row: AccountRow) =>
  [
    row.requiresThirdParty && 'tercero',
    row.requiresDocument && 'comprobante',
    row.requiresCostCenter && 'centro de costo',
    row.isMonetary && 'monetaria',
    row.currency,
  ]
    .filter(Boolean)
    .join(' · ');

export default async function AccountsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/plan', await searchParams, ['q', 'postable']);
  const { values } = query;
  const result = await apiFetch<Page<AccountRow>>(
    'erp',
    withQuery('/accounting/accounts', {
      q: values.q?.trim() || undefined,
      postable: oneOf(values.postable, ['true', 'false']),
      page: query.page,
      pageSize: 100,
    }),
  );
  const canConfigure = hasPermission(user.permissions, 'erp:accounting.configure');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Configuración contable"
        description="Plan Contable General Empresarial: se agregan subcuentas imputables bajo las existentes."
        actions={
          canConfigure && (
            <ActionButton
              label="Nueva subcuenta"
              title="Nueva subcuenta"
              description="La cuenta padre pasa a ser de agrupación (no recibe asientos)."
              submitLabel="Crear"
              request={{ api: 'erp', method: 'POST', path: '/accounting/accounts' }}
              fields={accountFields()}
              success="Subcuenta creada"
            />
          )
        }
      />
      <LinkTabs label="Configuración contable" tabs={setupTabs('accounts')} />
      <QueryForm
        path="/contabilidad/plan"
        fields={[{ name: 'q', label: 'Código o nombre', placeholder: '63' }]}
        values={values}
        keep={{ postable: values.postable }}
      />
      <FilterChips
        label="Tipo"
        options={[
          { value: 'true', label: 'Imputables' },
          { value: 'false', label: 'De agrupación' },
        ]}
        current={values.postable}
        href={(postable) => query.href({ postable })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.code}
        empty="No hay cuentas con este filtro."
        columns={[
          {
            header: 'Cuenta',
            cell: (row) => (
              <span style={{ paddingLeft: `${Math.max(0, row.level - 1) * 0.75}rem` }}>
                <span className="font-mono text-xs">{row.code}</span>{' '}
                <span className={row.isPostable ? '' : 'font-medium'}>{row.name}</span>
              </span>
            ),
          },
          { header: 'Naturaleza', cell: (row) => labelOf(NATURE, row.nature) },
          { header: 'Exige', cell: (row) => requirements(row) || '—' },
          {
            header: 'Estado',
            cell: (row) =>
              `${row.isPostable ? 'Imputable' : 'Agrupación'}${row.isActive ? '' : ' · inactiva'}${row.hasEntries ? ' · con asientos' : ''}`,
          },
          {
            header: '',
            align: 'right',
            cell: (row) =>
              canConfigure && (
                <div className="flex justify-end gap-2">
                  <ActionButton
                    label="Editar"
                    title={`${row.code} · ${row.name}`}
                    submitLabel="Guardar"
                    request={{ api: 'erp', method: 'PUT', path: `/accounting/accounts/${row.code}` }}
                    fields={accountFields(row)}
                    success="Cuenta guardada"
                    variant="ghost"
                    size="sm"
                  />
                  {(row.isPostable ? !row.hasEntries : true) && (
                    <ActionButton
                      label="Subcuenta"
                      title={`Subcuenta de ${row.code}`}
                      submitLabel="Crear"
                      request={{ api: 'erp', method: 'POST', path: '/accounting/accounts' }}
                      fields={accountFields(undefined, row.code)}
                      success="Subcuenta creada"
                      variant="ghost"
                      size="sm"
                    />
                  )}
                </div>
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

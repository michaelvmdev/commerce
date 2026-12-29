import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type Determination, determinationFields, setupTabs } from '@/features/accounting/accounting';
import { formatDate, limaToday } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Determinación de cuentas' };

export default async function DeterminationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/determinaciones', await searchParams, ['key']);
  const all = await apiFetch<Determination[]>('erp', '/accounting/account-determinations');
  const keys = [...new Set(all.map((item) => item.key))].sort();
  const key = keys.includes(query.values.key ?? '') ? query.values.key : undefined;
  const rows =
    key === undefined
      ? all
      : await apiFetch<Determination[]>('erp', withQuery('/accounting/account-determinations', { key }));
  const canConfigure = hasPermission(user.permissions, 'erp:accounting.configure');
  const today = limaToday();

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Configuración contable"
        description="La cuenta de cada clave de las reglas según las dimensiones del documento (categoría, canal, concepto…); sin dimensiones, la cuenta por defecto."
        actions={
          canConfigure && (
            <ActionButton
              label="Nueva determinación"
              title="Nueva determinación de cuenta"
              submitLabel="Crear"
              request={{ api: 'erp', method: 'POST', path: '/accounting/account-determinations' }}
              fields={determinationFields(today)}
              success="Determinación creada"
            />
          )
        }
      />
      <LinkTabs label="Configuración contable" tabs={setupTabs('determinations')} />
      <FilterChips
        label="Clave"
        options={keys.map((value) => ({ value, label: value }))}
        current={key}
        href={(value) => query.href({ key: value })}
      />
      <RecordTable
        rows={rows}
        rowKey={(row) => row.id}
        empty="No hay determinaciones."
        columns={[
          { header: 'Clave', cell: (row) => <span className="font-mono text-xs">{row.key}</span> },
          {
            header: 'Dimensiones',
            cell: (row) =>
              Object.entries(row.dimensions)
                .map(([name, value]) => `${name}: ${value}`)
                .join(', ') || 'Por defecto',
          },
          { header: 'Cuenta', cell: (row) => <span className="font-mono text-xs">{row.accountCode}</span> },
          { header: 'Prioridad', align: 'right', cell: (row) => row.priority },
          {
            header: 'Vigencia',
            cell: (row) =>
              `${formatDate(row.validFrom)} – ${row.validTo === null ? 'sin fin' : formatDate(row.validTo)}`,
          },
          {
            header: '',
            align: 'right',
            cell: (row) =>
              canConfigure && (
                <ActionButton
                  label="Editar"
                  title={`Determinación ${row.key}`}
                  submitLabel="Guardar"
                  request={{
                    api: 'erp',
                    method: 'PUT',
                    path: `/accounting/account-determinations/${row.id}`,
                  }}
                  fields={determinationFields(today, row)}
                  success="Determinación guardada"
                  variant="ghost"
                  size="sm"
                />
              ),
          },
        ]}
      />
    </div>
  );
}

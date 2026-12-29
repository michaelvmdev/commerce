import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ENTRY_STATUS,
  type EntryRow,
  JOURNALS,
  SOURCE_TYPE,
  entryTabs,
  periodParam,
} from '@/features/accounting/accounting';
import { formatDate, formatMoney } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Asientos contables' };

export default async function EntriesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad', await searchParams, [
    'period',
    'journalCode',
    'accountCode',
    'sourceType',
    'q',
  ]);
  const { values } = query;
  const result = await loadOrProblem(() =>
    apiFetch<Page<EntryRow>>(
      'erp',
      withQuery('/accounting/entries', {
        period: periodParam(values.period),
        journalCode: oneOf(values.journalCode, Object.keys(JOURNALS)),
        accountCode: values.accountCode?.trim() || undefined,
        sourceType: oneOf(values.sourceType, Object.keys(SOURCE_TYPE)),
        q: values.q?.trim() || undefined,
        page: query.page,
        pageSize: 50,
      }),
    ),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contabilidad"
        description="Asientos del libro diario, automáticos desde los módulos y manuales aprobados; los más recientes primero."
        actions={
          hasPermission(user.permissions, 'erp:accounting.post') && (
            <ActionButton
              label="Contabilizar pendientes"
              title="Contabilizar ahora"
              description="Genera los asientos de lo que está listo y extorna los que dejaron de corresponder. También corre cada día."
              submitLabel="Contabilizar"
              request={{ api: 'erp', method: 'POST', path: '/accounting/generation', noBody: true }}
              success="Contabilización terminada"
              variant="outline"
            />
          )
        }
      />
      <LinkTabs label="Contabilidad" tabs={entryTabs('entries')} />
      <QueryForm
        path="/contabilidad"
        fields={[
          { name: 'period', label: 'Periodo', type: 'month' },
          { name: 'accountCode', label: 'Cuenta', placeholder: '1041' },
          { name: 'q', label: 'CUO o glosa', placeholder: 'Buscar' },
        ]}
        values={values}
        keep={{ journalCode: values.journalCode, sourceType: values.sourceType }}
      />
      <FilterChips
        label="Diario"
        options={optionsOf(JOURNALS)}
        current={values.journalCode}
        href={(journalCode) => query.href({ journalCode })}
      />
      <FilterChips
        label="Origen"
        options={optionsOf(SOURCE_TYPE)}
        current={values.sourceType}
        href={(sourceType) => query.href({ sourceType })}
      />
      {!result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <>
          <RecordTable
            rows={result.value.items}
            rowKey={(row) => row.id}
            empty="No hay asientos con estos filtros."
            columns={[
              {
                header: 'CUO',
                cell: (row) => (
                  <Link
                    href={`/contabilidad/asientos/${row.id}`}
                    className="font-mono text-xs font-medium underline-offset-4 hover:underline"
                  >
                    {row.cuo}
                  </Link>
                ),
              },
              { header: 'Fecha', cell: (row) => formatDate(row.date) },
              { header: 'Diario', cell: (row) => `${row.journalCode}-${row.entryNumber}` },
              {
                header: 'Glosa',
                cell: (row) => (
                  <div className="grid">
                    <span>{row.description}</span>
                    {row.sourceType !== null && (
                      <span className="text-xs text-muted-foreground">
                        {labelOf(SOURCE_TYPE, row.sourceType)}
                      </span>
                    )}
                  </div>
                ),
              },
              { header: 'Estado', cell: (row) => <StatusBadge map={ENTRY_STATUS} value={row.status} /> },
              { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents) },
            ]}
          />
          <Pagination
            page={result.value.page}
            pageSize={result.value.pageSize}
            total={result.value.total}
            href={(page) => query.href({ page })}
          />
        </>
      )}
    </div>
  );
}

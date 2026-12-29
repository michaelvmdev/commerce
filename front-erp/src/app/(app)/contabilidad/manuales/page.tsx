import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { DownloadLink } from '@/components/download-link';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  MANUAL_KIND,
  MANUAL_STATUS,
  type ManualEntry,
  entryTabs,
  manualEntryFields,
  manualImportFields,
} from '@/features/accounting/accounting';
import { formatDate, formatMoney, limaToday } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Asientos manuales' };

export default async function ManualEntriesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/manuales', await searchParams, ['status', 'kind']);
  const { values } = query;
  const result = await apiFetch<Page<ManualEntry>>(
    'erp',
    withQuery('/accounting/manual-entries', {
      status: oneOf(values.status, Object.keys(MANUAL_STATUS)),
      kind: oneOf(values.kind, Object.keys(MANUAL_KIND)),
      page: query.page,
      pageSize: 50,
    }),
  );
  const canPost = hasPermission(user.permissions, 'erp:accounting.post');
  const today = limaToday();

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contabilidad"
        description="Ajustes, saldos de apertura y resumen de planilla: los aprueba otra persona antes de contabilizarse."
        actions={
          canPost && (
            <div className="flex flex-wrap gap-2">
              <DownloadLink api="erp" path="/accounting/manual-entries/template" label="Plantilla CSV" />
              <ActionButton
                label="Cargar CSV"
                title="Asiento desde la plantilla"
                description="Una fila por línea, con la cuenta, el debe o el haber y, si la cuenta lo pide, el tercero y el comprobante."
                submitLabel="Cargar"
                request={{ api: 'erp', method: 'POST', path: '/accounting/manual-entries/import' }}
                fields={manualImportFields(today)}
                redirect="/contabilidad/manuales/{id}"
                success="Asiento cargado como borrador"
                variant="outline"
              />
              <ActionButton
                label="Nuevo asiento"
                title="Asiento manual"
                description="Queda en borrador hasta enviarlo a aprobación."
                submitLabel="Guardar borrador"
                request={{ api: 'erp', method: 'POST', path: '/accounting/manual-entries' }}
                fields={manualEntryFields(today)}
                redirect="/contabilidad/manuales/{id}"
                success="Asiento guardado como borrador"
              />
            </div>
          )
        }
      />
      <LinkTabs label="Contabilidad" tabs={entryTabs('manual')} />
      <FilterChips
        label="Estado"
        options={optionsOf(MANUAL_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <FilterChips
        label="Tipo"
        options={optionsOf(MANUAL_KIND)}
        current={values.kind}
        href={(kind) => query.href({ kind })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay asientos manuales con estos filtros."
        columns={[
          {
            header: 'Número',
            cell: (row) => (
              <Link
                href={`/contabilidad/manuales/${row.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {row.code}
              </Link>
            ),
          },
          { header: 'Fecha', cell: (row) => formatDate(row.date) },
          {
            header: 'Glosa',
            cell: (row) => (
              <div className="grid">
                <span>{row.description}</span>
                <span className="text-xs text-muted-foreground">
                  {labelOf(MANUAL_KIND, row.kind)} · {row.journalCode}
                  {row.createdByName ? ` · ${row.createdByName}` : ''}
                </span>
              </div>
            ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={MANUAL_STATUS} value={row.status} /> },
          { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents) },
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

import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  PERIOD_STATUS,
  type PeriodRow,
  entryTabs,
  periodLabel,
  periodOf,
} from '@/features/accounting/accounting';
import { formatDateTime, limaToday } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Periodos contables' };

const SPECIAL: Readonly<Record<number, string>> = { 0: 'Apertura', 13: 'Cierre del ejercicio' };

export default async function PeriodsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/periodos', await searchParams, ['year']);
  const current = Number(limaToday().slice(0, 4));
  const years = [current + 1, current, current - 1, current - 2];
  const year = years.map(String).includes(query.values.year ?? '') ? Number(query.values.year) : current;
  const periods = await apiFetch<PeriodRow[]>('erp', withQuery('/accounting/periods', { year }));

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contabilidad"
        description="Cada mes se cierra con su lista de verificación: contabiliza lo pendiente y bloquea el periodo."
      />
      <LinkTabs label="Contabilidad" tabs={entryTabs('periods')} />
      <FilterChips
        label="Ejercicio"
        options={years.map((value) => ({ value: String(value), label: String(value) }))}
        current={String(year)}
        href={(value) => query.href({ year: value })}
        allLabel={null}
      />
      <RecordTable
        rows={periods}
        rowKey={(row) => String(row.month)}
        empty="El ejercicio aún no tiene periodos: se crean con el primer asiento."
        columns={[
          {
            header: 'Periodo',
            cell: (row) =>
              SPECIAL[row.month] !== undefined ? (
                `${SPECIAL[row.month]} ${row.year}`
              ) : (
                <Link
                  href={`/contabilidad/periodos/${periodOf(row.year, row.month)}`}
                  className="font-medium capitalize underline-offset-4 hover:underline"
                >
                  {periodLabel(periodOf(row.year, row.month))}
                </Link>
              ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={PERIOD_STATUS} value={row.status} /> },
          { header: 'Asientos', align: 'right', cell: (row) => row.entries },
          {
            header: 'Cierre',
            cell: (row) =>
              row.closedAt === null
                ? row.reopenedAt === null
                  ? '—'
                  : `Reabierto ${formatDateTime(row.reopenedAt)}`
                : `${formatDateTime(row.closedAt)}${row.closedBy ? ` por ${row.closedBy}` : ''}`,
          },
        ]}
      />
    </div>
  );
}

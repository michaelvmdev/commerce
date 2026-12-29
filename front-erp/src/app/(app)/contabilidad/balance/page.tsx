import type { Metadata } from 'next';
import Link from 'next/link';
import { DownloadLink } from '@/components/download-link';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import {
  type TrialBalance,
  balanceLabel,
  bookTabs,
  periodLabel,
  periodParam,
  previousPeriod,
} from '@/features/accounting/accounting';
import { formatMoney, limaToday } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Balance de comprobación' };

export default async function TrialBalancePage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/balance', await searchParams, ['period']);
  const period = periodParam(query.values.period) ?? limaToday().slice(0, 7);
  const balance = await apiFetch<TrialBalance>('erp', withQuery('/accounting/trial-balance', { period }));
  const squared = balance.totals.debitCents === balance.totals.creditCents;

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Libros contables"
        description="Saldo anterior del ejercicio, movimientos del mes y saldo final de cada cuenta imputable."
        actions={
          <div className="flex flex-wrap gap-2">
            <DownloadLink
              api="erp"
              path={`/accounting/exports/journal?period=${period}`}
              label="Libro diario (CSV)"
            />
            <DownloadLink
              api="erp"
              path={`/accounting/exports/ple/diario?period=${period}`}
              label="PLE Diario"
            />
            <DownloadLink
              api="erp"
              path={`/accounting/exports/ple/mayor?period=${period}`}
              label="PLE Mayor"
            />
          </div>
        }
      />
      <LinkTabs label="Libros" tabs={bookTabs('trial')} />
      <QueryForm
        path="/contabilidad/balance"
        fields={[
          { name: 'period', label: 'Periodo', type: 'month', placeholder: previousPeriod(limaToday()) },
        ]}
        values={{ period }}
      />
      <p className="text-sm">
        <span className="capitalize">{periodLabel(period)}</span>: debe{' '}
        {formatMoney(balance.totals.debitCents)} · haber {formatMoney(balance.totals.creditCents)}{' '}
        {squared ? '· cuadra' : <span className="text-destructive">· no cuadra</span>}
      </p>
      <RecordTable
        rows={balance.rows}
        rowKey={(row) => row.accountCode}
        empty="Sin movimientos en el ejercicio hasta este mes."
        columns={[
          {
            header: 'Cuenta',
            cell: (row) => (
              <Link
                href={`/contabilidad/mayor?accountCode=${row.accountCode}&period=${period}`}
                className="underline-offset-4 hover:underline"
              >
                <span className="font-mono text-xs">{row.accountCode}</span> {row.accountName}
              </Link>
            ),
          },
          {
            header: 'Saldo anterior',
            align: 'right',
            cell: (row) => balanceLabel(row.openingCents, formatMoney),
          },
          { header: 'Debe', align: 'right', cell: (row) => formatMoney(row.debitCents) },
          { header: 'Haber', align: 'right', cell: (row) => formatMoney(row.creditCents) },
          {
            header: 'Saldo final',
            align: 'right',
            cell: (row) => balanceLabel(row.closingCents, formatMoney),
          },
        ]}
      />
      <p className="text-xs text-muted-foreground">
        Saldos deudores en positivo y acreedores entre paréntesis.
      </p>
    </div>
  );
}

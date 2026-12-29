import type { Metadata } from 'next';
import Link from 'next/link';
import { DetailList } from '@/components/detail-list';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { type Ledger, NATURE, balanceLabel, bookTabs, periodParam } from '@/features/accounting/accounting';
import { formatDate, formatMoney, limaToday } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Libro mayor' };

const ACCOUNT = /^\d{1,10}$/;

export default async function LedgerPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/mayor', await searchParams, ['accountCode', 'period']);
  const accountCode = query.values.accountCode?.trim();
  const period = periodParam(query.values.period) ?? limaToday().slice(0, 7);
  const result =
    accountCode !== undefined && ACCOUNT.test(accountCode)
      ? await loadOrProblem(() =>
          apiFetch<Ledger>(
            'erp',
            withQuery('/accounting/ledger', { accountCode, period, page: query.page, pageSize: 100 }),
          ),
        )
      : null;

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Libros contables"
        description="Movimientos de una cuenta (con sus subcuentas) en el mes."
      />
      <LinkTabs label="Libros" tabs={bookTabs('ledger')} />
      <QueryForm
        path="/contabilidad/mayor"
        fields={[
          { name: 'accountCode', label: 'Cuenta', placeholder: '1041' },
          { name: 'period', label: 'Periodo', type: 'month' },
        ]}
        values={{ accountCode, period }}
      />
      {result === null ? (
        <p className="text-sm text-muted-foreground">Escribe el código de una cuenta (solo dígitos).</p>
      ) : !result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <>
          <Section title={`${result.value.account.code} · ${result.value.account.name}`}>
            <DetailList
              columns={4}
              items={[
                ['Naturaleza', labelOf(NATURE, result.value.account.nature)],
                ['Saldo anterior', balanceLabel(result.value.openingCents, formatMoney)],
                [
                  'Debe / Haber',
                  `${formatMoney(result.value.debitCents)} / ${formatMoney(result.value.creditCents)}`,
                ],
                ['Saldo final', balanceLabel(result.value.closingCents, formatMoney)],
              ]}
            />
          </Section>
          <RecordTable
            rows={result.value.movements.items}
            rowKey={(item) => `${item.entryId}:${item.lineNumber}`}
            empty="Sin movimientos en el mes."
            columns={[
              { header: 'Fecha', cell: (item) => formatDate(item.date) },
              {
                header: 'Asiento',
                cell: (item) => (
                  <Link
                    href={`/contabilidad/asientos/${item.entryId}`}
                    className="font-mono text-xs underline-offset-4 hover:underline"
                  >
                    {item.cuo}
                  </Link>
                ),
              },
              {
                header: 'Glosa',
                cell: (item) => (
                  <div className="grid">
                    <span>{item.description}</span>
                    <span className="text-xs text-muted-foreground">
                      {item.accountCode !== result.value.account.code && `${item.accountCode} · `}
                      {item.thirdParty !== null &&
                        `${item.thirdParty.docNumber} ${item.thirdParty.name ?? ''} · `}
                      {item.document !== null &&
                        `${item.document.typeCode} ${item.document.series ?? ''}-${item.document.number ?? ''}`}
                    </span>
                  </div>
                ),
              },
              {
                header: 'Debe',
                align: 'right',
                cell: (item) => (item.debitCents === 0 ? '' : formatMoney(item.debitCents)),
              },
              {
                header: 'Haber',
                align: 'right',
                cell: (item) => (item.creditCents === 0 ? '' : formatMoney(item.creditCents)),
              },
              {
                header: 'Saldo',
                align: 'right',
                cell: (item) => balanceLabel(item.balanceCents, formatMoney),
              },
            ]}
          />
          <Pagination
            page={result.value.movements.page}
            pageSize={result.value.movements.pageSize}
            total={result.value.movements.total}
            href={(page) => query.href({ page })}
          />
        </>
      )}
    </div>
  );
}

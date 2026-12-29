import type { Metadata } from 'next';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type AccountAnalysis, balanceLabel, bookTabs } from '@/features/accounting/accounting';
import { formatDate, formatMoney, limaToday } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Análisis de cuenta' };

const ACCOUNT = /^\d{1,10}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function AnalysisPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/analisis', await searchParams, ['accountCode', 'date']);
  const accountCode = query.values.accountCode?.trim();
  const date =
    query.values.date !== undefined && DATE.test(query.values.date) ? query.values.date : limaToday();
  const result =
    accountCode !== undefined && ACCOUNT.test(accountCode)
      ? await loadOrProblem(() =>
          apiFetch<AccountAnalysis>('erp', withQuery('/accounting/account-analysis', { accountCode, date })),
        )
      : null;

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Libros contables"
        description="Saldo de una cuenta por tercero y comprobante a una fecha: para cuadrar cuentas por cobrar, por pagar y anticipos."
      />
      <LinkTabs label="Libros" tabs={bookTabs('analysis')} />
      <QueryForm
        path="/contabilidad/analisis"
        fields={[
          { name: 'accountCode', label: 'Cuenta', placeholder: '4212' },
          { name: 'date', label: 'Al', type: 'date' },
        ]}
        values={{ accountCode, date }}
      />
      {result === null ? (
        <p className="text-sm text-muted-foreground">Escribe el código de una cuenta (solo dígitos).</p>
      ) : !result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <>
          <p className="text-sm">
            <span className="font-medium">
              {result.value.account.code} · {result.value.account.name}
            </span>{' '}
            al {formatDate(result.value.date)}: saldo {balanceLabel(result.value.totalCents, formatMoney)}
            {result.value.withoutThirdPartyCents !== 0 &&
              `, de ello ${balanceLabel(result.value.withoutThirdPartyCents, formatMoney)} sin tercero`}
            .
          </p>
          {result.value.thirdParties.length === 0 && (
            <p className="text-sm text-muted-foreground">Ningún tercero con saldo.</p>
          )}
          {result.value.thirdParties.map((party) => (
            <Section
              key={`${party.docType ?? ''}:${party.docNumber}`}
              title={`${party.docNumber} · ${party.name ?? 'Sin nombre'}`}
              description={`Debe ${formatMoney(party.debitCents)} · Haber ${formatMoney(party.creditCents)} · Saldo ${balanceLabel(party.balanceCents, formatMoney)}`}
            >
              <RecordTable
                rows={party.documents}
                rowKey={(doc, index) =>
                  `${doc.typeCode ?? ''}${doc.series ?? ''}${doc.number ?? ''}:${index}`
                }
                empty="Saldo sin comprobante."
                columns={[
                  {
                    header: 'Comprobante',
                    cell: (doc) =>
                      doc.typeCode === null
                        ? 'Sin comprobante'
                        : `${doc.typeCode} ${doc.series ?? ''}-${doc.number ?? ''}`,
                  },
                  { header: 'Emisión', cell: (doc) => formatDate(doc.documentDate) },
                  { header: 'Vencimiento', cell: (doc) => formatDate(doc.dueDate) },
                  {
                    header: 'Saldo',
                    align: 'right',
                    cell: (doc) => balanceLabel(doc.balanceCents, formatMoney),
                  },
                ]}
              />
            </Section>
          ))}
        </>
      )}
    </div>
  );
}

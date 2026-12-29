import type { Metadata } from 'next';
import { DetailList } from '@/components/detail-list';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type IgvReport, TAX_BUCKET, type TaxBucket, reportTabs } from '@/features/reports/reports';
import { formatMoney } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'IGV del periodo' };

const PERIOD = /^\d{4}-\d{2}$/;

function BucketTable({ rows, empty }: { readonly rows: readonly TaxBucket[]; readonly empty: string }) {
  return (
    <RecordTable
      rows={rows}
      rowKey={(row) => row.key}
      empty={empty}
      columns={[
        { header: 'Tipo', cell: (row) => TAX_BUCKET[row.key] ?? row.key },
        { header: 'Documentos', align: 'right', cell: (row) => row.documents },
        { header: 'Base imponible', align: 'right', cell: (row) => formatMoney(row.taxableCents) },
        { header: 'IGV', align: 'right', cell: (row) => formatMoney(row.igvCents) },
        { header: 'Otros', align: 'right', cell: (row) => formatMoney(row.otherCents) },
        { header: 'Total', align: 'right', cell: (row) => formatMoney(row.totalCents) },
      ]}
    />
  );
}

export default async function IgvPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  await requirePermission('erp:reports.read');
  const query = listQuery('/reportes/igv', await searchParams, ['period']);
  const { values } = query;
  const period = values.period !== undefined && PERIOD.test(values.period) ? values.period : undefined;
  const result = await loadOrProblem(() => apiFetch<IgvReport>('erp', withQuery('/reports/igv', { period })));

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Reportes"
        description="Débito fiscal de lo emitido menos crédito fiscal de lo registrado: una liquidación simplificada para revisar con el contador."
      />
      <LinkTabs label="Reportes" tabs={reportTabs('/reportes/igv')} />
      <QueryForm
        path="/reportes/igv"
        fields={[{ name: 'period', label: 'Periodo', type: 'month' }]}
        values={values}
      />
      {!result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <>
          <Section title={`Periodo ${result.value.period}`}>
            <DetailList
              columns={3}
              items={[
                ['Débito fiscal (ventas)', formatMoney(result.value.settlement.debitCents)],
                ['Crédito fiscal (compras)', formatMoney(result.value.settlement.creditCents)],
                result.value.settlement.igvPayableCents > 0
                  ? ['IGV a pagar', formatMoney(result.value.settlement.igvPayableCents)]
                  : ['Saldo a favor', formatMoney(result.value.settlement.creditBalanceCents)],
                ['Base de ventas', formatMoney(result.value.settlement.salesTaxableCents)],
                ['Base de compras', formatMoney(result.value.settlement.purchasesTaxableCents)],
                result.value.importPerceptionsCents > 0 && [
                  'Percepciones de importación',
                  formatMoney(result.value.importPerceptionsCents),
                ],
              ]}
            />
            {result.value.pendingSunat > 0 && (
              <p className="text-sm text-destructive">
                {result.value.pendingSunat} comprobantes del periodo aún no los acepta SUNAT: la cifra puede
                cambiar.
              </p>
            )}
          </Section>
          <Section title="Ventas">
            <BucketTable rows={result.value.sales} empty="Sin comprobantes emitidos en el periodo." />
          </Section>
          <Section title="Compras e importaciones">
            <BucketTable
              rows={result.value.purchases}
              empty="Sin facturas de proveedor ni DAM en el periodo."
            />
          </Section>
          <p className="text-xs text-muted-foreground">
            No incluye el saldo a favor del mes anterior, retenciones ni percepciones de compras locales.
          </p>
        </>
      )}
    </div>
  );
}

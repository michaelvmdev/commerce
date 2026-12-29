import type { Metadata } from 'next';
import { DetailList } from '@/components/detail-list';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type LossReport, reportTabs } from '@/features/reports/reports';
import { formatMoney } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Mermas' };

export default async function LossesPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  await requirePermission('erp:reports.read');
  const query = listQuery('/reportes/mermas', await searchParams, ['year']);
  const { values } = query;
  const year = values.year !== undefined && /^\d{4}$/.test(values.year) ? values.year : undefined;
  const result = await loadOrProblem(() =>
    apiFetch<LossReport>('erp', withQuery('/reports/losses', { year })),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Reportes"
        description="Salidas por merma, desmedro, robo y consumo interno del año a su costo; los desmedros se comparan con 10 UIT."
      />
      <LinkTabs label="Reportes" tabs={reportTabs('/reportes/mermas')} />
      <QueryForm
        path="/reportes/mermas"
        fields={[{ name: 'year', label: 'Año', type: 'number', placeholder: '2026' }]}
        values={values}
      />
      {!result.ok ? (
        <p className="text-sm text-destructive">{result.message}</p>
      ) : (
        <>
          <Section title={`Año ${result.value.year}`}>
            <DetailList
              columns={3}
              items={[
                ['Total al costo', formatMoney(result.value.totalValueCents)],
                ['Desmedros', formatMoney(result.value.desmedroValueCents)],
                [
                  'Límite (10 UIT)',
                  result.value.desmedroLimitCents === null
                    ? 'Sin UIT configurada'
                    : formatMoney(result.value.desmedroLimitCents),
                ],
              ]}
            />
            {result.value.notaryRequired === true && (
              <p className="text-sm text-destructive">
                Los desmedros superan 10 UIT: la destrucción va ante notario con aviso previo a SUNAT.
              </p>
            )}
          </Section>
          <RecordTable
            rows={result.value.rows}
            rowKey={(row) => row.kind}
            columns={[
              { header: 'Tipo', cell: (row) => row.label },
              { header: 'Documentos', align: 'right', cell: (row) => row.documents },
              { header: 'Unidades', align: 'right', cell: (row) => row.units },
              { header: 'Valor', align: 'right', cell: (row) => formatMoney(row.valueCents) },
            ]}
          />
        </>
      )}
    </div>
  );
}

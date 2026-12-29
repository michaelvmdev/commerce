import type { Metadata } from 'next';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type PendingView, SOURCE_TYPE, entryTabs, periodParam } from '@/features/accounting/accounting';
import { formatDate, formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Pendientes de contabilizar' };

export default async function PendingPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/pendientes', await searchParams, ['period']);
  const { values } = query;
  const view = await apiFetch<PendingView>(
    'erp',
    withQuery('/accounting/pending', { period: periodParam(values.period) }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contabilidad"
        description="Lo que no se pudo contabilizar (con el motivo) y lo que espera un paso previo. Se corrige la regla o el dato y se vuelve a contabilizar."
      />
      <LinkTabs label="Contabilidad" tabs={entryTabs('pending')} />
      <QueryForm
        path="/contabilidad/pendientes"
        fields={[{ name: 'period', label: 'Periodo', type: 'month' }]}
        values={values}
      />
      <Section title="Con error al contabilizar">
        <RecordTable
          rows={view.issues}
          rowKey={(issue) => `${issue.sourceType}:${issue.sourceId}`}
          empty="Nada con error."
          columns={[
            {
              header: 'Documento',
              cell: (issue) => (
                <div className="grid">
                  <span className="font-medium">{issue.reference}</span>
                  <span className="text-xs text-muted-foreground">
                    {labelOf(SOURCE_TYPE, issue.sourceType)}
                  </span>
                </div>
              ),
            },
            { header: 'Fecha', cell: (issue) => formatDate(issue.sourceDate) },
            {
              header: 'Motivo',
              cell: (issue) => (
                <div className="grid">
                  <span>{issue.message}</span>
                  <span className="font-mono text-xs text-muted-foreground">{issue.code}</span>
                </div>
              ),
            },
            { header: 'Visto desde', cell: (issue) => formatDateTime(issue.firstSeenAt) },
          ]}
        />
      </Section>
      <Section title="Esperando un paso previo">
        <RecordTable
          rows={view.waiting}
          rowKey={(item) => `${item.sourceType}:${item.label}`}
          empty="Nada en espera."
          columns={[
            { header: 'Qué', cell: (item) => item.label },
            { header: 'Documentos', align: 'right', cell: (item) => item.count },
            {
              header: 'El más antiguo',
              cell: (item) => (item.oldest === null ? '—' : formatDate(item.oldest)),
            },
          ]}
        />
      </Section>
    </div>
  );
}

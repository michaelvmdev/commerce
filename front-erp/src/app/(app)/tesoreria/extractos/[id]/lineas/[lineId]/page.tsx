import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action/action-form';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { Badge } from '@commerce/ui/components/badge';
import { type LineCandidates, MATCH_TYPE, reconcileFields, signedAmount } from '@/features/treasury/treasury';
import { formatDate, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Conciliar línea' };

export default async function ReconcileLinePage({
  params,
}: {
  readonly params: Promise<{ readonly id: string; readonly lineId: string }>;
}) {
  await requirePermission('erp:treasury.reconcile');
  const { id, lineId } = await params;
  const data = await loadOrNotFound(() =>
    apiFetch<LineCandidates>('erp', `/treasury/statement-lines/${encodeURIComponent(lineId)}/candidates`),
  );
  if (data === null || data.line.statementId !== id) notFound();
  const { line } = data;
  const money = (cents: number) => formatMoney(cents, line.currency);
  const back = `/tesoreria/extractos/${id}`;

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: back, label: 'Extracto' }}
        title="Conciliar línea"
        description={`${formatDate(line.date)} · ${line.description} · ${money(line.amountCents)}`}
      />
      <Section title="Línea del banco">
        <DetailList
          columns={4}
          items={[
            ['Fecha', formatDate(line.date)],
            ['Descripción', line.description],
            ['Operación', line.reference ?? '—'],
            ['Monto', money(line.amountCents)],
          ]}
        />
      </Section>
      <Section
        title="Documentos posibles"
        description="Registrados ±30 días, de la cuenta o la moneda; primero los del monto exacto y los que la línea menciona."
      >
        <RecordTable
          rows={data.candidates}
          rowKey={(candidate) => `${candidate.type}:${candidate.id}`}
          empty="No hay documentos que puedan ser esta línea: concílala con conceptos sin documento."
          columns={[
            { header: 'Tipo', cell: (candidate) => labelOf(MATCH_TYPE, candidate.type) },
            { header: 'Documento', cell: (candidate) => candidate.label },
            { header: 'Fecha', cell: (candidate) => (candidate.date ? formatDate(candidate.date) : '—') },
            {
              header: 'Monto',
              align: 'right',
              cell: (candidate) => (
                <div className="grid">
                  <span>{money(signedAmount(candidate))}</span>
                  {candidate.feeCents > 0 && (
                    <span className="text-xs text-muted-foreground">
                      comisión {money(candidate.feeCents)}
                    </span>
                  )}
                </div>
              ),
            },
            {
              header: '',
              cell: (candidate) => (
                <div className="flex flex-wrap gap-1">
                  {candidate.exactAmount && <Badge variant="secondary">Monto exacto</Badge>}
                  {candidate.mentioned && <Badge variant="secondary">Mencionado</Badge>}
                  {candidate.daysApart !== null && (
                    <span className="text-xs text-muted-foreground">{candidate.daysApart} días</span>
                  )}
                </div>
              ),
            },
          ]}
        />
      </Section>
      <Section title="Partidas" description={`Deben sumar ${money(line.amountCents)}.`}>
        <ActionForm
          request={{ api: 'erp', path: `/treasury/statement-lines/${line.id}/reconciliation` }}
          fields={reconcileFields(data)}
          submitLabel="Conciliar"
          redirect={back}
          success="Línea conciliada"
        />
      </Section>
    </div>
  );
}

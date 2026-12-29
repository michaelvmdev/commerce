import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { CLOSING_CHECK, CLOSING_STATUS, type Closing } from '@/features/receivables/receivables';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Cierre del día' };

export default async function ClosingPage({
  params,
}: {
  readonly params: Promise<{ readonly date: string }>;
}) {
  const user = await requirePermission('erp:receivables.read');
  const { date } = await params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) notFound();
  const closing = await loadOrNotFound(() => apiFetch<Closing>('erp', `/receivables/closings/${date}`));
  if (closing === null) notFound();
  const canClose = hasPermission(user.permissions, 'erp:treasury.reconcile') && closing.status !== 'closed';
  const withExceptions = closing.exceptions.length > 0;

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/cobranzas/cierres', label: 'Cierre diario' }}
        title={`Cierre del ${formatDate(closing.date)}`}
        badge={<StatusBadge map={CLOSING_STATUS} value={closing.status} />}
        description={`${closing.summary.paidOrders} pedidos pagados · ${formatMoney(closing.summary.salesCents)} · ${closing.exceptions.length} excepciones`}
        actions={
          canClose && (
            <>
              <ActionButton
                label="Volver a calcular"
                variant="outline"
                request={{ api: 'erp', path: '/receivables/closings', body: { date: closing.date } }}
                success="Cierre recalculado"
              />
              <ActionButton
                label="Cerrar el día"
                title={`Cerrar el ${formatDate(closing.date)}`}
                description={
                  withExceptions
                    ? 'Con excepciones hay que explicar por qué se cierra igual.'
                    : 'Queda cerrado y no se vuelve a calcular.'
                }
                request={{ api: 'erp', path: `/receivables/closings/${closing.date}/close` }}
                fields={[
                  {
                    name: 'notes',
                    label: 'Notas',
                    kind: 'textarea',
                    required: withExceptions,
                    minLength: withExceptions ? 10 : undefined,
                    maxLength: 1000,
                  },
                ]}
                confirm={{ title: '¿Cerrar el día?', description: 'No se puede deshacer.' }}
                success="Día cerrado"
              />
            </>
          )
        }
      />
      <Section title="Resumen">
        <DetailList
          columns={4}
          items={[
            ['Pedidos pagados', closing.summary.paidOrders],
            ['Ventas', formatMoney(closing.summary.salesCents)],
            ['Cargos', formatMoney(closing.summary.chargesCents)],
            ['Reembolsos', formatMoney(closing.summary.refundsCents)],
            ['Comprobantes emitidos', closing.summary.invoicesIssued],
            ['Notas de crédito', closing.summary.creditNotesIssued],
            ['Liquidado neto', formatMoney(closing.summary.settlementsNetCents)],
            ['Calculado', formatDateTime(closing.updatedAt)],
            closing.closedAt !== null && [
              'Cerrado',
              `${formatDateTime(closing.closedAt)} · ${closing.closedBy?.name ?? '—'}`,
            ],
            closing.summary.closingNotes !== null && ['Notas del cierre', closing.summary.closingNotes],
          ]}
        />
      </Section>
      <Section title="Excepciones">
        <RecordTable
          rows={closing.exceptions}
          rowKey={(exception, index) => `${exception.check}:${exception.reference}:${index}`}
          empty="Los ocho controles cuadran."
          columns={[
            { header: 'Control', cell: (exception) => labelOf(CLOSING_CHECK, exception.check) },
            {
              header: 'Referencia',
              cell: (exception) => <span className="font-mono text-xs">{exception.reference}</span>,
            },
            { header: 'Detalle', cell: (exception) => exception.message },
            {
              header: 'Monto',
              align: 'right',
              cell: (exception) =>
                exception.amountCents === null ? '—' : formatMoney(exception.amountCents),
            },
          ]}
        />
      </Section>
    </div>
  );
}

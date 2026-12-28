import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  RECONCILIATION_CHECK,
  RECONCILIATION_STATUS,
  type Reconciliation,
} from '@/features/store/payments/payments';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Conciliación del día' };

export default async function ReconciliationPage({
  params,
}: {
  readonly params: Promise<{ readonly date: string }>;
}) {
  await requirePermission('ecommerce:payments.refund');
  const { date } = await params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) notFound();
  const day = await loadOrNotFound(() =>
    apiFetch<Reconciliation>('store', `/backoffice/payment-reconciliations/${date}`),
  );
  if (day === null) notFound();
  const { summary } = day;

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/tienda/conciliaciones', label: 'Conciliación con Culqi' }}
        title={`Conciliación del ${formatDate(day.date)}`}
        badge={<StatusBadge map={RECONCILIATION_STATUS} value={day.status} />}
        description={`${day.runs} ${day.runs === 1 ? 'corrida' : 'corridas'} · la última el ${formatDateTime(day.lastRunAt)}`}
        actions={
          <>
            <ActionButton
              label="Volver a conciliar"
              variant="outline"
              request={{
                api: 'store',
                path: '/backoffice/payment-reconciliations',
                body: { date: day.date },
              }}
              success="Conciliación actualizada"
            />
            {day.status === 'exceptions' && (
              <ActionButton
                label="Dar por revisado"
                request={{
                  api: 'store',
                  path: `/backoffice/payment-reconciliations/${day.date}/review`,
                  body: { version: day.version },
                }}
                fields={[
                  {
                    name: 'notes',
                    label: 'Qué se hizo con las diferencias',
                    kind: 'textarea',
                    required: true,
                    minLength: 10,
                    maxLength: 500,
                  },
                ]}
                success="Día revisado"
              />
            )}
          </>
        }
      />
      <Section title="Resumen">
        <DetailList
          columns={4}
          items={[
            ['Cobros en Culqi', `${summary.gatewayCharges} · ${formatMoney(summary.gatewayChargesCents)}`],
            ['Cobros en la tienda', `${summary.localCharges} · ${formatMoney(summary.localChargesCents)}`],
            [
              'Devoluciones en Culqi',
              `${summary.gatewayRefunds} · ${formatMoney(summary.gatewayRefundsCents)}`,
            ],
            [
              'Devoluciones en la tienda',
              `${summary.localRefunds} · ${formatMoney(summary.localRefundsCents)}`,
            ],
          ]}
        />
      </Section>
      <Section title={`Diferencias (${day.exceptions.length})`}>
        <RecordTable
          rows={day.exceptions}
          rowKey={(row) => `${row.check}-${row.reference}`}
          empty="Todo cuadra: no hay diferencias."
          columns={[
            { header: 'Control', cell: (row) => RECONCILIATION_CHECK[row.check] ?? row.check },
            {
              header: 'Referencia',
              cell: (row) => <span className="font-mono text-xs">{row.reference}</span>,
            },
            { header: 'Detalle', cell: (row) => row.message },
            {
              header: 'Monto',
              align: 'right',
              cell: (row) => (row.amountCents === null ? '—' : formatMoney(row.amountCents)),
            },
          ]}
        />
      </Section>
      {day.review && (
        <Section title="Revisión">
          <DetailList
            items={[
              ['Revisado', formatDateTime(day.review.at)],
              ['Notas', day.review.notes ?? '—'],
            ]}
          />
        </Section>
      )}
    </div>
  );
}

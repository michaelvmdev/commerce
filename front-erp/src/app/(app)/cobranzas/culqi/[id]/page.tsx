import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CREDIT_KIND,
  PSP_STATUS,
  type PspReceivable,
  SETTLEMENT_ITEM_KIND,
} from '@/features/receivables/receivables';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Cobro con tarjeta' };

export default async function PspReceivablePage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  await requirePermission('erp:receivables.read');
  const { id } = await params;
  const receivable = await loadOrNotFound(() =>
    apiFetch<PspReceivable>('erp', `/receivables/${encodeURIComponent(id)}`),
  );
  if (receivable === null) notFound();
  const money = (cents: number) => formatMoney(cents, receivable.currency);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/cobranzas/culqi', label: 'Cobros con tarjeta' }}
        title={`Cargo ${receivable.chargeId}`}
        badge={<StatusBadge map={PSP_STATUS} value={receivable.status} />}
        description={`${receivable.provider} · saldo ${money(receivable.balanceCents)}`}
      />
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            ['Proveedor', receivable.provider],
            [
              'Pedido',
              receivable.salesOrderId ? (
                <Link key="o" href={`/ventas/${receivable.salesOrderId}`} className="underline">
                  {receivable.salesOrderNumber ?? 'Ver'}
                </Link>
              ) : (
                '—'
              ),
            ],
            ['Cliente', receivable.customerName ?? '—'],
            ['Cobrado', formatDateTime(receivable.chargedAt)],
            ['Cargo', money(receivable.totalCents)],
            ['Devuelto', money(receivable.creditedCents)],
            ['Liquidado', money(receivable.paidCents)],
            ['Saldo', money(receivable.balanceCents)],
            receivable.estimatedFeeCents !== null && [
              'Comisión estimada',
              money(receivable.estimatedFeeCents),
            ],
          ]}
        />
      </Section>
      <Section title="Reembolsos y contracargos">
        <RecordTable
          rows={receivable.credits}
          rowKey={(credit) => credit.id}
          empty="Sin reembolsos ni contracargos."
          columns={[
            { header: 'Tipo', cell: (credit) => <StatusBadge map={CREDIT_KIND} value={credit.kind} /> },
            {
              header: 'Referencia',
              cell: (credit) => <span className="font-mono text-xs">{credit.externalId}</span>,
            },
            { header: 'Devolución', cell: (credit) => credit.returnExternalId ?? '—' },
            { header: 'Fecha', cell: (credit) => formatDateTime(credit.occurredAt) },
            {
              header: 'Monto',
              align: 'right',
              cell: (credit) => money(credit.kind === 'reversal' ? -credit.amountCents : credit.amountCents),
            },
          ]}
        />
      </Section>
      <Section title="Liquidaciones">
        <RecordTable
          rows={receivable.settlements}
          rowKey={(settlement) => `${settlement.settlementId}:${settlement.kind}`}
          empty="Todavía no aparece en una liquidación."
          columns={[
            {
              header: 'Liquidación',
              cell: (settlement) => (
                <Link
                  href={`/cobranzas/liquidaciones/${settlement.settlementId}`}
                  className="underline-offset-4 hover:underline"
                >
                  {settlement.externalId}
                </Link>
              ),
            },
            { header: 'Fecha', cell: (settlement) => formatDate(settlement.settlementDate) },
            { header: 'Fila', cell: (settlement) => labelOf(SETTLEMENT_ITEM_KIND, settlement.kind) },
            { header: 'Monto', align: 'right', cell: (settlement) => money(settlement.amountCents) },
            {
              header: 'Comisión + IGV',
              align: 'right',
              cell: (settlement) => money(settlement.feeCents + settlement.feeTaxCents),
            },
          ]}
        />
      </Section>
    </div>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  COLLECTION_ACTION,
  CUSTOMER_RECEIVABLE_STATUS,
  type CustomerReceivable,
  collectionActionFields,
} from '@/features/receivables/receivables';
import { formatDate, formatDateTime, formatMoney, limaToday } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Cuenta por cobrar' };

export default async function CustomerReceivablePage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:receivables.read');
  const { id } = await params;
  const receivable = await loadOrNotFound(() =>
    apiFetch<CustomerReceivable>('erp', `/receivables/b2b/${encodeURIComponent(id)}`),
  );
  if (receivable === null) notFound();
  const canCollect = hasPermission(user.permissions, 'erp:receivables.collect');
  const money = (cents: number) => formatMoney(cents, receivable.currency);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/cobranzas', label: 'Cartera B2B' }}
        title={`Factura ${receivable.invoiceNumber}`}
        badge={<StatusBadge map={CUSTOMER_RECEIVABLE_STATUS} value={receivable.status} />}
        description={`${receivable.customer.name} · saldo ${money(receivable.balanceCents)}`}
        actions={
          canCollect &&
          receivable.balanceCents > 0 && (
            <ActionButton
              label="Registrar gestión"
              title={`Gestión de cobranza de ${receivable.invoiceNumber}`}
              description="Queda en el historial y no se edita."
              request={{ api: 'erp', path: `/receivables/b2b/${receivable.id}/collection-actions` }}
              fields={collectionActionFields(formatDate(limaToday()))}
              success="Gestión registrada"
            />
          )
        }
      />
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            [
              'Cliente',
              <Link key="c" href={`/ventas/clientes/${receivable.customer.id}`} className="underline">
                {receivable.customer.name} · {receivable.customer.documentNumber}
              </Link>,
            ],
            [
              'Comprobante',
              <Link key="i" href={`/facturacion/${receivable.invoiceId}`} className="underline">
                {receivable.invoiceNumber}
              </Link>,
            ],
            ['Pedido', receivable.salesOrderNumber ?? '—'],
            ['Emisión', formatDate(receivable.issueDate)],
            ['Vence', formatDate(receivable.dueDate)],
            receivable.daysOverdue > 0 && ['Días vencida', receivable.daysOverdue],
            ['Total', money(receivable.totalCents)],
            receivable.withheldCents > 0 && ['Retención', money(receivable.withheldCents)],
            ['Cobrado', money(receivable.paidCents)],
            ['Saldo', money(receivable.balanceCents)],
          ]}
        />
      </Section>
      <Section title="Cuotas">
        <RecordTable
          rows={receivable.installments}
          rowKey={(installment) => installment.id}
          columns={[
            { header: 'Cuota', cell: (installment) => installment.number },
            { header: 'Vence', cell: (installment) => formatDate(installment.dueDate) },
            { header: 'Monto', align: 'right', cell: (installment) => money(installment.amountCents) },
            { header: 'Cobrado', align: 'right', cell: (installment) => money(installment.paidCents) },
            { header: 'Saldo', align: 'right', cell: (installment) => money(installment.balanceCents) },
            {
              header: 'Estado',
              cell: (installment) => (
                <StatusBadge map={CUSTOMER_RECEIVABLE_STATUS} value={installment.status} />
              ),
            },
            {
              header: 'Cobros',
              cell: (installment) =>
                installment.applications.length === 0 ? (
                  '—'
                ) : (
                  <ul className="grid text-xs">
                    {installment.applications.map((application) => (
                      <li key={`${application.receiptId}:${application.appliedAt}`}>
                        <Link href={`/cobranzas/cobros/${application.receiptId}`} className="underline">
                          {application.receiptNumber}
                        </Link>{' '}
                        · {money(application.amountCents)} · {formatDate(application.appliedAt)}
                      </li>
                    ))}
                  </ul>
                ),
            },
          ]}
        />
      </Section>
      <Section title="Gestiones de cobranza">
        <RecordTable
          rows={receivable.actions}
          rowKey={(action) => action.id}
          empty="Sin gestiones todavía."
          columns={[
            { header: 'Fecha', cell: (action) => formatDateTime(action.performedAt) },
            {
              header: 'Gestión',
              cell: (action) =>
                `${labelOf(COLLECTION_ACTION, action.action)}${action.dunningOffsetDays === null ? '' : ` (secuencia, día ${action.dunningOffsetDays})`}`,
            },
            { header: 'Con quién', cell: (action) => action.contactName ?? '—' },
            { header: 'Resultado', cell: (action) => action.result ?? '—' },
            {
              header: 'Promesa',
              cell: (action) =>
                action.promiseDate
                  ? `${formatDate(action.promiseDate)} · ${money(action.promiseAmountCents ?? 0)}`
                  : '—',
            },
            { header: 'Quién', cell: (action) => action.performedBy?.name ?? 'Secuencia automática' },
          ]}
        />
      </Section>
    </div>
  );
}

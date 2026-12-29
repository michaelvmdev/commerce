import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { b2bCustomerOptions, openInstallmentOptions } from '@/features/receivables/options';
import {
  RECEIPT_MEDIUM,
  RECEIPT_STATUS,
  type Receipt,
  applyFields,
} from '@/features/receivables/receivables';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Cobro' };

export default async function ReceiptPage({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const user = await requirePermission('erp:receivables.read');
  const { id } = await params;
  const receipt = await loadOrNotFound(() =>
    apiFetch<Receipt>('erp', `/receivables/receipts/${encodeURIComponent(id)}`),
  );
  if (receipt === null) notFound();
  const canApply = hasPermission(user.permissions, 'erp:receivables.collect') && receipt.availableCents > 0;
  const [customers, installments] = await Promise.all([
    canApply && receipt.customer === null ? b2bCustomerOptions() : [],
    canApply && receipt.customer !== null ? openInstallmentOptions(receipt.customer.id) : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/cobranzas/cobros', label: 'Cobros' }}
        title={`Cobro ${receipt.number}`}
        badge={<StatusBadge map={RECEIPT_STATUS} value={receipt.status} />}
        description={`${receipt.customer?.name ?? 'Sin identificar'} · ${formatMoney(receipt.amountCents)} · disponible ${formatMoney(receipt.availableCents)}`}
        actions={
          canApply && (
            <ActionButton
              label={receipt.customer === null ? 'Identificar y aplicar' : 'Aplicar a cuotas'}
              title={`Aplicar ${receipt.number}`}
              description={
                receipt.customer === null
                  ? 'El cliente se fija una sola vez; luego se aplica a sus cuotas más antiguas.'
                  : 'Elige cuotas o déjalo vacío para aplicar a las más antiguas primero.'
              }
              request={{
                api: 'erp',
                path: `/receivables/receipts/${receipt.id}/apply`,
                body: { version: receipt.version },
              }}
              fields={applyFields(receipt, customers, installments)}
              confirm={{ title: '¿Aplicar el cobro?', description: 'Las aplicaciones no se deshacen.' }}
              success="Cobro aplicado"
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
              receipt.customer ? (
                <Link key="c" href={`/cobranzas?customerId=${receipt.customer.id}`} className="underline">
                  {receipt.customer.name} · {receipt.customer.documentNumber}
                </Link>
              ) : (
                'Sin identificar'
              ),
            ],
            ['Fecha', formatDate(receipt.receiptDate)],
            ['Medio', labelOf(RECEIPT_MEDIUM, receipt.medium)],
            ['Operación', receipt.operationNumber ?? '—'],
            [
              'Cuenta',
              receipt.bankAccount
                ? `${receipt.bankAccount.bankName} ${receipt.bankAccount.accountNumber}`
                : '—',
            ],
            ['Monto', formatMoney(receipt.amountCents)],
            ['Aplicado', formatMoney(receipt.appliedCents)],
            ['Disponible', formatMoney(receipt.availableCents)],
            ['Registró', `${receipt.createdBy?.name ?? '—'} · ${formatDateTime(receipt.createdAt)}`],
            receipt.notes !== null && ['Notas', receipt.notes],
          ]}
        />
      </Section>
      <Section title="Aplicado a">
        <RecordTable
          rows={receipt.applications}
          rowKey={(application) => `${application.installmentId}:${application.appliedAt}`}
          empty="Todavía no se aplicó."
          columns={[
            {
              header: 'Factura',
              cell: (application) => (
                <Link
                  href={`/cobranzas/${application.receivableId}`}
                  className="underline-offset-4 hover:underline"
                >
                  {application.invoiceNumber}
                </Link>
              ),
            },
            { header: 'Cuota', cell: (application) => application.installmentNumber },
            { header: 'Aplicado el', cell: (application) => formatDateTime(application.appliedAt) },
            { header: 'Monto', align: 'right', cell: (application) => formatMoney(application.amountCents) },
          ]}
        />
      </Section>
    </div>
  );
}

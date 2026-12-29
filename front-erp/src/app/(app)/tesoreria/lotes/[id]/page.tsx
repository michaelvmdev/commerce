import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  BATCH_STATUS,
  type Batch,
  PAYMENT_MEDIUM,
  PAYMENT_STATUS,
  REASON_FIELDS,
  executionFields,
} from '@/features/treasury/treasury';
import { formatDate, formatDateTime, formatMoney, limaToday } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Lote de pagos' };

export default async function PaymentBatchPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:treasury.read');
  const { id } = await params;
  const batch = await loadOrNotFound(() =>
    apiFetch<Batch>('erp', `/treasury/batches/${encodeURIComponent(id)}`),
  );
  if (batch === null) notFound();
  const canPrepare = hasPermission(user.permissions, 'erp:treasury.prepare_payments');
  const path = `/treasury/batches/${batch.id}`;
  const version = { version: batch.version };
  const payable = batch.status === 'approved' || batch.status === 'executing';
  const today = limaToday();

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/tesoreria', label: 'Lotes de pago' }}
        title={`Lote ${batch.number}`}
        badge={<StatusBadge map={BATCH_STATUS} value={batch.status} />}
        description={`${batch.payments} ${batch.payments === 1 ? 'pago' : 'pagos'} · ${formatMoney(batch.totalCents, batch.currency)} · programado el ${formatDate(batch.scheduledDate)}`}
        actions={
          canPrepare && (
            <>
              {batch.status === 'draft' && (
                <ActionButton
                  label="Enviar a aprobación"
                  request={{ api: 'erp', path: `${path}/submit`, body: version }}
                  confirm={{
                    title: '¿Enviar el lote a aprobación?',
                    description: 'Lo aprueba otra persona con 2FA; mientras tanto no cambia.',
                  }}
                  success="Lote enviado a aprobación"
                />
              )}
              {(batch.status === 'draft' || batch.status === 'approved') && (
                <ActionButton
                  label="Anular"
                  variant="destructive"
                  title={`Anular ${batch.number}`}
                  description="Las cuotas quedan libres para otro lote."
                  request={{ api: 'erp', path: `${path}/cancel`, body: version }}
                  fields={[{ ...REASON_FIELDS[0]!, maxLength: 500 }]}
                  confirm={{ title: '¿Anular el lote?', description: 'No se puede deshacer.' }}
                  success="Lote anulado"
                />
              )}
            </>
          )
        }
      />
      {batch.statusReason && <p className="text-sm text-muted-foreground">{batch.statusReason}</p>}
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            [
              'Cuenta de origen',
              batch.sourceAccount
                ? `${batch.sourceAccount.bankName} ${batch.sourceAccount.accountNumber}`
                : '—',
            ],
            ['Moneda', batch.currency],
            ['Preparó', `${batch.preparedBy?.name ?? '—'} · ${formatDateTime(batch.createdAt)}`],
            batch.approvalRequestId !== null && [
              'Aprobación',
              <Link key="a" href={`/aprobaciones/${batch.approvalRequestId}`} className="underline">
                Ver solicitud
              </Link>,
            ],
            batch.approvedAt !== null && ['Aprobado', formatDateTime(batch.approvedAt)],
            batch.executedAt !== null && ['Completado', formatDateTime(batch.executedAt)],
            batch.cancelledAt !== null && ['Anulado', formatDateTime(batch.cancelledAt)],
            batch.notes !== null && ['Notas', batch.notes],
          ]}
        />
      </Section>
      <Section
        title="Pagos"
        description={
          payable
            ? 'Haz cada pago en la banca por internet y registra su número de operación; si no salió, márcalo como fallido.'
            : undefined
        }
      >
        <RecordTable
          rows={batch.paymentList}
          rowKey={(payment) => payment.id}
          columns={[
            { header: 'Pago', cell: (payment) => <span className="font-medium">{payment.number}</span> },
            {
              header: 'Proveedor',
              cell: (payment) => (
                <div className="grid">
                  <span>{payment.supplier.legalName}</span>
                  <span className="text-xs text-muted-foreground">{payment.supplier.documentNumber}</span>
                </div>
              ),
            },
            {
              header: 'Cuenta de destino',
              cell: (payment) =>
                payment.supplierAccount ? (
                  <div className="grid text-xs">
                    <span>
                      {payment.supplierAccount.bankName} {payment.supplierAccount.accountNumber}
                    </span>
                    {payment.supplierAccount.cci && (
                      <span className="text-muted-foreground">CCI {payment.supplierAccount.cci}</span>
                    )}
                    <span className="text-muted-foreground">{payment.supplierAccount.holderName}</span>
                  </div>
                ) : (
                  '—'
                ),
            },
            {
              header: 'Cuotas',
              cell: (payment) => (
                <ul className="grid text-xs">
                  {payment.allocations.map((allocation) => (
                    <li key={allocation.installmentId}>
                      <Link href={`/cuentas-por-pagar/${allocation.invoice.id}`} className="underline">
                        {allocation.invoice.number}
                      </Link>{' '}
                      cuota {allocation.installmentNumber} ·{' '}
                      {formatMoney(allocation.amountCents, payment.currency)}
                    </li>
                  ))}
                </ul>
              ),
            },
            {
              header: 'Monto',
              align: 'right',
              cell: (payment) => formatMoney(payment.amountCents, payment.currency),
            },
            {
              header: 'Estado',
              cell: (payment) => (
                <div className="grid gap-1">
                  <StatusBadge map={PAYMENT_STATUS} value={payment.status} />
                  {payment.paymentDate && (
                    <span className="text-xs text-muted-foreground">
                      {formatDate(payment.paymentDate)} · {labelOf(PAYMENT_MEDIUM, payment.medium ?? '')}
                      {payment.operationNumber ? ` · ${payment.operationNumber}` : ''}
                      {payment.bankFeeCents > 0 ? ` · comisión ${formatMoney(payment.bankFeeCents)}` : ''}
                    </span>
                  )}
                  {payment.failureReason && (
                    <span className="text-xs text-destructive">{payment.failureReason}</span>
                  )}
                </div>
              ),
            },
            {
              header: '',
              cell: (payment) =>
                canPrepare &&
                payable &&
                payment.status === 'approved' && (
                  <div className="flex flex-wrap gap-2">
                    <ActionButton
                      label="Registrar pago"
                      size="sm"
                      title={`Pago ${payment.number}`}
                      description={`${formatMoney(payment.amountCents, payment.currency)} a ${payment.supplier.legalName}.`}
                      request={{
                        api: 'erp',
                        path: `${path}/payments/${payment.id}/execution`,
                        body: version,
                      }}
                      fields={executionFields(today)}
                      confirm={{
                        title: '¿Registrar el pago?',
                        description: 'Baja las cuotas y la cuenta por pagar; no se deshace.',
                      }}
                      success="Pago registrado"
                    />
                    <ActionButton
                      label="Fallido"
                      size="sm"
                      variant="outline"
                      title={`Pago ${payment.number} fallido`}
                      description="Sus cuotas quedan libres para otro lote."
                      request={{ api: 'erp', path: `${path}/payments/${payment.id}/failure`, body: version }}
                      fields={REASON_FIELDS}
                      success="Pago marcado como fallido"
                    />
                  </div>
                ),
            },
          ]}
        />
      </Section>
    </div>
  );
}

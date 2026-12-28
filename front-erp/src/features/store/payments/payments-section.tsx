import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import {
  CHARGE_STATUS,
  DISPUTE_STATUS,
  EVIDENCE_FIELDS,
  OPEN_DISPUTE,
  PAYMENT_METHOD,
  REFUND_STATUS,
  RESOLUTION_FIELDS,
  type StorePayment,
} from './payments';

/** Cobros de un pedido de la tienda con sus devoluciones de dinero y contracargos. */
export function PaymentsSection({
  payments,
  currency,
  canRefund,
  canManage,
}: {
  readonly payments: readonly StorePayment[];
  readonly currency: string;
  readonly canRefund: boolean;
  readonly canManage: boolean;
}) {
  const money = (cents: number) => formatMoney(cents, currency);
  if (payments.length === 0) {
    return (
      <Section title="Pagos">
        <p className="text-sm text-muted-foreground">El cliente todavía no intentó pagar.</p>
      </Section>
    );
  }
  return (
    <>
      {payments.map((payment) => {
        const refunds = payment.refunds;
        const disputes = payment.disputes;
        return (
          <Section
            key={payment.id}
            title={`Pago con ${labelOf(PAYMENT_METHOD, payment.method).toLowerCase()} · ${money(payment.amountCents)}`}
            actions={
              canManage &&
              payment.providerChargeId !== null && (
                <ActionButton
                  label="Consultar en Culqi"
                  variant="outline"
                  size="sm"
                  request={{ api: 'store', path: `/backoffice/payments/${payment.id}/sync`, noBody: true }}
                  success="Pago conciliado con Culqi"
                />
              )
            }
          >
            <DetailList
              columns={4}
              items={[
                ['Estado', <StatusBadge key="status" map={CHARGE_STATUS} value={payment.status} />],
                [
                  'Medio',
                  payment.cardBrand
                    ? `${payment.cardBrand} •••• ${payment.cardLast4 ?? ''}${
                        payment.installments && payment.installments > 1
                          ? ` · ${payment.installments} cuotas`
                          : ''
                      }`
                    : labelOf(PAYMENT_METHOD, payment.method),
                ],
                ['Cobrado', payment.paidAt ? formatDateTime(payment.paidAt) : '—'],
                ['Cargo en Culqi', payment.providerChargeId ?? '—'],
                ['Devuelto', money(payment.refundedCents)],
                ['Por devolver', money(payment.refundableCents)],
                payment.providerFeeCents !== null && ['Comisión (sin IGV)', money(payment.providerFeeCents)],
                payment.stray && ['Cobro tardío o duplicado', 'Se devuelve solo'],
                payment.failureMessage !== null && [
                  'Error',
                  [payment.failureCode, payment.failureMessage].filter(Boolean).join(' · '),
                ],
              ]}
            />
            {refunds.length > 0 && (
              <RecordTable
                rows={refunds}
                rowKey={(refund) => refund.id}
                columns={[
                  { header: 'Devolución', cell: (refund) => formatDateTime(refund.createdAt) },
                  { header: 'Motivo', cell: (refund) => refund.reason },
                  {
                    header: 'Estado',
                    cell: (refund) => (
                      <div className="grid gap-1">
                        <StatusBadge map={REFUND_STATUS} value={refund.status} />
                        {refund.failureMessage && (
                          <span className="text-xs text-destructive">{refund.failureMessage}</span>
                        )}
                      </div>
                    ),
                  },
                  { header: 'Monto', align: 'right', cell: (refund) => money(refund.amountCents) },
                ]}
              />
            )}
            {disputes.length > 0 && (
              <RecordTable
                rows={disputes}
                rowKey={(dispute) => dispute.id}
                columns={[
                  {
                    header: 'Contracargo',
                    cell: (dispute) => (
                      <div className="grid">
                        <span>{dispute.reason ?? 'Sin motivo informado'}</span>
                        <span className="text-xs text-muted-foreground">
                          Abierto el {formatDateTime(dispute.openedAt)}
                          {dispute.providerDisputeId && ` · ${dispute.providerDisputeId}`}
                        </span>
                        {dispute.evidence?.notes && (
                          <span className="text-xs">Defensa: {dispute.evidence.notes}</span>
                        )}
                      </div>
                    ),
                  },
                  {
                    header: 'Plazo de defensa',
                    cell: (dispute) => (dispute.evidenceDueAt ? formatDateTime(dispute.evidenceDueAt) : '—'),
                  },
                  {
                    header: 'Estado',
                    cell: (dispute) => <StatusBadge map={DISPUTE_STATUS} value={dispute.status} />,
                  },
                  { header: 'Monto', align: 'right', cell: (dispute) => money(dispute.amountCents) },
                  {
                    header: '',
                    align: 'right',
                    cell: (dispute) =>
                      canRefund &&
                      OPEN_DISPUTE.has(dispute.status) && (
                        <span className="flex justify-end gap-2">
                          <ActionButton
                            label="Anotar defensa"
                            variant="outline"
                            size="sm"
                            request={{ api: 'store', path: `/backoffice/disputes/${dispute.id}/evidence` }}
                            fields={EVIDENCE_FIELDS}
                            success="Defensa anotada"
                          />
                          <ActionButton
                            label="Registrar resultado"
                            size="sm"
                            request={{ api: 'store', path: `/backoffice/disputes/${dispute.id}/resolution` }}
                            fields={RESOLUTION_FIELDS}
                            confirm={{
                              title: '¿Registrar el resultado?',
                              description: 'El ERP ajusta la cuenta por cobrar a Culqi; no se puede cambiar.',
                            }}
                            success="Resultado registrado"
                          />
                        </span>
                      ),
                  },
                ]}
              />
            )}
            {payment.attempts.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">
                  Intentos de cobro ({payment.attempts.length})
                </summary>
                <ol className="mt-2 grid gap-1">
                  {payment.attempts.map((attempt) => (
                    <li key={attempt.id} className="flex flex-wrap items-center gap-2">
                      <span className="text-muted-foreground">{formatDateTime(attempt.createdAt)}</span>
                      <StatusBadge map={CHARGE_STATUS} value={attempt.status} />
                      <span>{labelOf(PAYMENT_METHOD, attempt.method)}</span>
                      {(attempt.errorCode || attempt.message) && (
                        <span className="text-muted-foreground">
                          {[attempt.errorCode, attempt.message].filter(Boolean).join(' · ')}
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </Section>
        );
      })}
    </>
  );
}

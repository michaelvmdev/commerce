import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { DownloadLink } from '@/components/download-link';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  APPROVAL_STATE,
  CONFORMITY,
  DEPOSIT_FIELDS,
  DETRACTION_STATUS,
  INVOICE_STATUS,
  type Invoice,
  MATCH_RESULT,
  MATCH_STATUS,
  PAYABLE_STATUS,
  PAYMENT_FORM,
  canDisconform,
} from '@/features/payables/payables';
import { formatDate, formatDateTime, formatMoney, limaToday, trimDecimal } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Factura de proveedor' };

const REASON = [
  { name: 'reason', label: 'Motivo', kind: 'textarea', required: true, minLength: 3, maxLength: 500 },
] as const;
const FILE_KIND: Record<string, string> = { xml: 'XML', pdf: 'PDF', cdr: 'CDR', other: 'Archivo' };

export default async function SupplierInvoicePage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:payables.read');
  const { id } = await params;
  const invoice = await loadOrNotFound(() =>
    apiFetch<Invoice>('erp', `/payables/invoices/${encodeURIComponent(id)}`),
  );
  if (invoice === null) notFound();
  const canWrite = hasPermission(user.permissions, 'erp:payables.write');
  const path = `/payables/invoices/${invoice.id}`;
  const version = { version: invoice.version };
  const { currency, payable, detraction } = invoice;
  const cancelled = invoice.status === 'cancelled';
  const nothingPaid = (payable?.paidCents ?? 0) === 0 && detraction?.status !== 'deposited';

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/cuentas-por-pagar', label: 'Facturas de proveedor' }}
        title={`Factura ${invoice.number}`}
        badge={
          <>
            <StatusBadge map={INVOICE_STATUS} value={invoice.status} />
            <StatusBadge map={MATCH_STATUS} value={invoice.matchStatus} />
          </>
        }
        description={`${invoice.supplier.legalName} · ${formatMoney(invoice.totalCents, currency)}`}
        actions={
          canWrite &&
          !cancelled && (
            <>
              {invoice.approval === 'rejected' && (
                <ActionButton
                  label="Pedir aprobación de nuevo"
                  request={{ api: 'erp', path: `${path}/approval`, body: version }}
                  confirm={{
                    title: '¿Pedir otra vez la aprobación?',
                    description: 'Se abre una solicitud nueva.',
                  }}
                  success="Aprobación pedida"
                />
              )}
              {detraction !== null && detraction.status !== 'deposited' && (
                <ActionButton
                  label="Registrar depósito de la detracción"
                  variant="outline"
                  title="Depósito de la detracción"
                  description={`${formatMoney(detraction.amountCents)} en la cuenta del Banco de la Nación del proveedor.`}
                  request={{
                    api: 'erp',
                    path: `/payables/detractions/${detraction.id}/deposit`,
                    body: version,
                  }}
                  fields={DEPOSIT_FIELDS}
                  success="Depósito registrado"
                />
              )}
              {canDisconform(invoice, limaToday()) && (
                <ActionButton
                  label="Disconformidad"
                  variant="outline"
                  title="Disconformidad con la factura"
                  description={`Hasta el ${formatDate(invoice.conformityDeadline)}; retiene el pago.`}
                  request={{ api: 'erp', path: `${path}/disconformity`, body: version }}
                  fields={[...REASON]}
                  confirm={{ title: '¿Registrar la disconformidad?', description: 'No se puede deshacer.' }}
                  success="Disconformidad registrada"
                />
              )}
              {nothingPaid && invoice.approval !== 'pending' && (
                <ActionButton
                  label="Anular"
                  variant="destructive"
                  title={`Anular ${invoice.number}`}
                  description="Lo facturado vuelve a la orden de compra."
                  request={{ api: 'erp', path: `${path}/cancel`, body: version }}
                  fields={[...REASON]}
                  confirm={{ title: '¿Anular la factura?', description: 'No se puede deshacer.' }}
                  success="Factura anulada"
                />
              )}
            </>
          )
        }
      />
      {invoice.statusReason && <p className="text-sm text-muted-foreground">{invoice.statusReason}</p>}
      <Section title="Comprobante">
        <DetailList
          columns={3}
          items={[
            ['Proveedor', `${invoice.supplier.legalName} · ${invoice.supplier.documentNumber}`],
            [
              'Orden de compra',
              invoice.purchaseOrder ? (
                <Link key="o" href={`/compras/${invoice.purchaseOrder.id}`} className="underline">
                  {invoice.purchaseOrder.number}
                </Link>
              ) : (
                'Gasto sin OC'
              ),
            ],
            ['Emisión', formatDate(invoice.issueDate)],
            ['Vencimiento', invoice.dueDate ? formatDate(invoice.dueDate) : '—'],
            ['Periodo tributario', invoice.taxPeriod],
            ['Forma de pago', labelOf(PAYMENT_FORM, invoice.paymentForm)],
            [
              'Moneda',
              invoice.exchangeRate ? `${currency} (tipo de cambio ${invoice.exchangeRate})` : currency,
            ],
            ['Recibida', formatDateTime(invoice.receivedAt)],
            ['Registró', invoice.createdBy?.name ?? '—'],
            invoice.approval !== null && [
              'Aprobación',
              invoice.approvalRequestId ? (
                <Link key="a" href={`/aprobaciones/${invoice.approvalRequestId}`} className="underline">
                  {labelOf(APPROVAL_STATE, invoice.approval)}
                </Link>
              ) : (
                labelOf(APPROVAL_STATE, invoice.approval)
              ),
            ],
            invoice.conformity !== null && [
              'Conformidad',
              `${labelOf(CONFORMITY, invoice.conformity)}${invoice.conformityDeadline ? ` (plazo ${formatDate(invoice.conformityDeadline)})` : ''}`,
            ],
            invoice.disconformityReason !== null && [
              'Motivo de la disconformidad',
              invoice.disconformityReason,
            ],
            invoice.cancelledAt !== null && ['Anulada', formatDateTime(invoice.cancelledAt)],
            invoice.notes !== null && ['Notas', invoice.notes],
          ]}
        />
        {invoice.files.length > 0 && (
          <div className="flex flex-wrap gap-3 text-sm">
            {invoice.files.map((file) => (
              <DownloadLink
                key={file.fileId}
                api="erp"
                path={`/files/${file.fileId}/content`}
                label={FILE_KIND[file.kind] ?? file.kind}
              />
            ))}
          </div>
        )}
      </Section>
      <Section title="Líneas y match con la OC">
        <RecordTable
          rows={invoice.lines}
          rowKey={(line) => String(line.lineNumber)}
          columns={[
            { header: '#', cell: (line) => line.lineNumber },
            {
              header: 'Descripción',
              cell: (line) => (
                <div className="grid">
                  <span>{line.description}</span>
                  {line.variant && (
                    <span className="font-mono text-xs text-muted-foreground">{line.variant.sku}</span>
                  )}
                </div>
              ),
            },
            { header: 'Cantidad', align: 'right', cell: (line) => trimDecimal(line.quantity, 0) },
            {
              header: 'Valor unitario',
              align: 'right',
              cell: (line) => `${currency} ${trimDecimal(line.unitPrice)}`,
            },
            { header: 'Base', align: 'right', cell: (line) => formatMoney(line.taxableBaseCents, currency) },
            { header: 'IGV', align: 'right', cell: (line) => formatMoney(line.igvCents, currency) },
            { header: 'Total', align: 'right', cell: (line) => formatMoney(line.totalCents, currency) },
            {
              header: 'Match',
              cell: (line) =>
                line.match ? (
                  <div className="grid gap-1">
                    <StatusBadge map={MATCH_RESULT} value={line.match.result} />
                    {line.match.priceDifferenceCents !== null && line.match.priceDifferenceCents !== 0 && (
                      <span className="text-xs text-muted-foreground">
                        Precio {formatMoney(line.match.priceDifferenceCents, currency)}
                      </span>
                    )}
                    {line.match.quantityDifference !== null && line.match.quantityDifference !== '0' && (
                      <span className="text-xs text-muted-foreground">
                        Cantidad {line.match.quantityDifference}
                      </span>
                    )}
                  </div>
                ) : (
                  '—'
                ),
            },
          ]}
        />
        <DetailList
          columns={4}
          items={[
            ['Base imponible', formatMoney(invoice.taxableBaseCents, currency)],
            ['IGV', formatMoney(invoice.igvCents, currency)],
            invoice.nonTaxableCents !== 0 && ['No gravado', formatMoney(invoice.nonTaxableCents, currency)],
            invoice.iscCents !== 0 && ['ISC', formatMoney(invoice.iscCents, currency)],
            invoice.icbperCents !== 0 && ['ICBPER', formatMoney(invoice.icbperCents, currency)],
            invoice.otherTaxesCents !== 0 && [
              'Otros tributos',
              formatMoney(invoice.otherTaxesCents, currency),
            ],
            ['Total', formatMoney(invoice.totalCents, currency)],
            ['Neto a pagar', formatMoney(invoice.netToPayCents, currency)],
          ]}
        />
      </Section>
      {payable !== null && (
        <Section
          title="Cuenta por pagar"
          actions={<StatusBadge map={PAYABLE_STATUS} value={payable.status} />}
          description={payable.holdReason ? `Retenida: ${payable.holdReason}` : undefined}
        >
          <DetailList
            columns={3}
            items={[
              ['Neto a pagar', formatMoney(payable.netToPayCents, currency)],
              ['Pagado', formatMoney(payable.paidCents, currency)],
              ['Saldo', formatMoney(payable.netToPayCents - payable.paidCents, currency)],
            ]}
          />
          <RecordTable
            rows={payable.installments}
            rowKey={(installment) => String(installment.number)}
            columns={[
              { header: 'Cuota', cell: (installment) => installment.number },
              { header: 'Vence', cell: (installment) => formatDate(installment.dueDate) },
              {
                header: 'Monto',
                align: 'right',
                cell: (installment) => formatMoney(installment.amountCents, currency),
              },
              {
                header: 'Pagado',
                align: 'right',
                cell: (installment) => formatMoney(installment.paidCents, currency),
              },
              {
                header: 'Estado',
                cell: (installment) => <StatusBadge map={PAYABLE_STATUS} value={installment.status} />,
              },
            ]}
          />
        </Section>
      )}
      {detraction !== null && (
        <Section
          title="Detracción"
          actions={<StatusBadge map={DETRACTION_STATUS} value={detraction.status} />}
        >
          <DetailList
            columns={3}
            items={[
              ['Código', `${detraction.code} · ${detraction.ratePercent} %`],
              ['Base', formatMoney(detraction.baseAmountCents)],
              ['Monto', formatMoney(detraction.amountCents)],
              ['Vence', formatDate(detraction.dueDate)],
              ['Cuenta', detraction.depositAccount ?? '—'],
              detraction.depositedAt !== null && [
                'Depositada',
                `${formatDate(detraction.depositedAt)} · constancia ${detraction.certificateNumber ?? '—'}`,
              ],
            ]}
          />
        </Section>
      )}
    </div>
  );
}

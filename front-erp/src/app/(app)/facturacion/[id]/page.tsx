import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  BILLING_STATUS,
  CREDIT_NOTE_REASON,
  PENDING_SUNAT,
  igvAffectationLabel,
} from '@/features/billing/labels';
import type { InvoiceDetail } from '@/features/billing/types';
import { DOC_TYPE, IDENTITY_DOCUMENT } from '@/features/sales/labels';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Comprobante' };

function ExternalLink({ href, label }: { readonly href: string | null; readonly label: string }) {
  if (href === null) return null;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
      {label}
    </a>
  );
}

export default async function InvoicePage({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const user = await requirePermission('erp:billing.read');
  const { id } = await params;
  const invoice = await loadOrNotFound(() =>
    apiFetch<InvoiceDetail>('erp', `/billing/invoices/${encodeURIComponent(id)}`),
  );
  if (invoice === null) notFound();
  const canIssue = hasPermission(user.permissions, 'erp:billing.issue');
  const money = (cents: number) => formatMoney(cents, invoice.currency);
  const { totals, pse, customer } = invoice;
  const files = [
    { href: pse.pdfUrl, label: 'PDF' },
    { href: pse.xmlUrl, label: 'XML' },
    { href: pse.cdrUrl, label: 'CDR' },
  ].filter((file) => file.href !== null);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/facturacion', label: 'Comprobantes' }}
        title={`${labelOf(DOC_TYPE, invoice.docType)} ${invoice.fullNumber}`}
        badge={<StatusBadge map={BILLING_STATUS} value={invoice.status} />}
        description={`${customer.name} · emitida el ${formatDate(invoice.issueDate)}`}
        actions={
          canIssue &&
          PENDING_SUNAT.has(invoice.status) && (
            <ActionButton
              label="Reintentar ahora"
              variant="outline"
              request={{ api: 'erp', path: `/billing/invoices/${invoice.id}/retry`, noBody: true }}
              success="El envío a SUNAT quedó programado para ahora"
            />
          )
        }
      />

      {invoice.lastError !== null && PENDING_SUNAT.has(invoice.status) && (
        <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          Último error ({invoice.retryCount} {invoice.retryCount === 1 ? 'intento' : 'intentos'}):{' '}
          {invoice.lastError}
          {invoice.nextAttemptAt !== null && ` · próximo intento ${formatDateTime(invoice.nextAttemptAt)}`}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Cliente">
          <DetailList
            items={[
              ['Nombre', customer.name],
              [
                'Documento',
                `${labelOf(IDENTITY_DOCUMENT, customer.documentType)} ${customer.documentNumber}`,
              ],
              ['Dirección', customer.address ?? '—'],
              ['Correo', customer.email ?? '—'],
            ]}
          />
        </Section>
        <Section title="Comprobante">
          <DetailList
            items={[
              ['Tipo SUNAT', `${invoice.sunatDocCode} · ${labelOf(DOC_TYPE, invoice.docType)}`],
              [
                'Pedido',
                invoice.salesOrder === null ? (
                  (invoice.reference ?? '—')
                ) : (
                  <Link
                    href={`/ventas/${invoice.salesOrder.id}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {invoice.salesOrder.number}
                  </Link>
                ),
              ],
              ...(invoice.referenceInvoice === null
                ? []
                : ([
                    [
                      'Modifica a',
                      <Link
                        key="ref"
                        href={`/facturacion/${invoice.referenceInvoice.id}`}
                        className="underline-offset-4 hover:underline"
                      >
                        {invoice.referenceInvoice.fullNumber}
                      </Link>,
                    ],
                    [
                      'Motivo',
                      `${invoice.noteReasonCode ?? ''} ${
                        invoice.noteReasonCode === null
                          ? ''
                          : (CREDIT_NOTE_REASON[invoice.noteReasonCode] ?? '')
                      }${invoice.noteReason === null ? '' : ` · ${invoice.noteReason}`}`.trim() || '—',
                    ],
                  ] as const)),
              ['Emitido', invoice.issuedAt === null ? '—' : formatDateTime(invoice.issuedAt)],
              ['Enviado', invoice.sentAt === null ? '—' : formatDateTime(invoice.sentAt)],
              ['Aceptado', invoice.acceptedAt === null ? '—' : formatDateTime(invoice.acceptedAt)],
            ]}
          />
        </Section>
      </div>

      <Section title="Líneas">
        <RecordTable
          rows={invoice.lines}
          rowKey={(line) => String(line.lineNumber)}
          empty="Sin líneas."
          columns={[
            { header: '#', cell: (line) => line.lineNumber },
            {
              header: 'Descripción',
              cell: (line) => (
                <div>
                  <div>{line.description}</div>
                  <div className="text-xs text-muted-foreground">
                    {[line.sku, igvAffectationLabel(line.igvAffectationCode), line.isFree ? 'Gratuito' : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              ),
            },
            {
              header: 'Cantidad',
              align: 'right',
              cell: (line) => `${line.quantity} ${line.uomCode}`,
            },
            {
              header: 'Precio unitario',
              align: 'right',
              cell: (line) => <span className="tabular-nums">{Number(line.unitPrice).toFixed(2)}</span>,
            },
            {
              header: 'Descuento',
              align: 'right',
              cell: (line) => (line.discountCents === 0 ? '—' : money(line.discountCents)),
            },
            { header: 'Base', align: 'right', cell: (line) => money(line.taxableBaseCents) },
            { header: 'IGV', align: 'right', cell: (line) => money(line.igvCents) },
            {
              header: 'Total',
              align: 'right',
              cell: (line) => <span className="font-medium tabular-nums">{money(line.totalCents)}</span>,
            },
          ]}
        />
        <DetailList
          columns={2}
          items={[
            ['Gravado', money(totals.taxableBaseCents)],
            ...(totals.exemptCents > 0 ? ([['Exonerado', money(totals.exemptCents)]] as const) : []),
            ...(totals.unaffectedCents > 0 ? ([['Inafecto', money(totals.unaffectedCents)]] as const) : []),
            ...(totals.freeCents > 0 ? ([['Gratuito', money(totals.freeCents)]] as const) : []),
            ...(totals.totalDiscountCents > 0
              ? ([['Descuentos', money(totals.totalDiscountCents)]] as const)
              : []),
            ['IGV', money(totals.igvCents)],
            ['Total', <strong key="total">{money(totals.totalCents)}</strong>],
          ]}
        />
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="SUNAT">
          <DetailList
            items={[
              ['Proveedor (PSE)', pse.provider ?? '—'],
              ['Respuesta', [pse.responseCode, pse.responseMessage].filter(Boolean).join(' · ') || '—'],
              [
                'Hash',
                pse.hashCode === null ? (
                  '—'
                ) : (
                  <code key="hash" className="break-all text-xs">
                    {pse.hashCode}
                  </code>
                ),
              ],
              [
                'Archivos',
                files.length === 0 ? (
                  'Todavía no hay archivos'
                ) : (
                  <span key="files" className="flex gap-3">
                    {files.map((file) => (
                      <ExternalLink key={file.label} href={file.href} label={file.label} />
                    ))}
                  </span>
                ),
              ],
            ]}
          />
        </Section>
        <Section title={`Notas que lo modifican (${invoice.notes.length})`}>
          <RecordTable
            rows={invoice.notes}
            rowKey={(note) => note.id}
            empty="Ninguna nota modifica este comprobante."
            columns={[
              {
                header: 'Nota',
                cell: (note) => (
                  <Link
                    href={`/facturacion/${note.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {note.fullNumber}
                  </Link>
                ),
              },
              { header: 'SUNAT', cell: (note) => <StatusBadge map={BILLING_STATUS} value={note.status} /> },
              { header: 'Total', align: 'right', cell: (note) => money(note.totalCents) },
            ]}
          />
        </Section>
      </div>

      <Section title="Historial">
        <ol className="grid gap-2 text-sm">
          {invoice.history.map((event, index) => (
            <li key={`${event.occurredAt}-${index}`} className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">{formatDateTime(event.occurredAt)}</span>
              <StatusBadge map={BILLING_STATUS} value={event.status} />
              {(event.code !== null || event.message !== null) && (
                <span>{[event.code, event.message].filter(Boolean).join(' · ')}</span>
              )}
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

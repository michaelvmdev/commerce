import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { BILLING_STATUS } from '@/features/billing/labels';
import {
  RETURN_KIND,
  STEP_STATUS,
  type Sale,
  type SessionRow,
  mediumText,
  returnFields,
} from '@/features/pos/pos';
import { DOC_TYPE } from '@/features/sales/labels';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr, loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Venta de caja' };

export default async function PosSalePage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:pos.read');
  const canSell = hasPermission(user.permissions, 'erp:pos.sell');
  const { id } = await params;
  const sale = await loadOrNotFound(() => apiFetch<Sale>('erp', `/pos/sales/${id}`));
  if (sale === null) notFound();
  const path = `/pos/sales/${sale.id}`;
  const voided = sale.returns.some((item) => item.kind === 'void');
  const returnable =
    sale.status === 'completed' && !voided && sale.lines.some((l) => l.quantity > l.quantityReturned);

  // Turnos abiertos para registrar la anulación o devolución (el ERP exige la misma caja).
  const [open, recent] =
    canSell && returnable
      ? await Promise.all([
          loadOr(() => apiFetch<Page<SessionRow>>('erp', '/pos/sessions?status=open&pageSize=100'), null),
          loadOr(() => apiFetch<Page<SessionRow>>('erp', '/pos/sessions?pageSize=100'), null),
        ])
      : [null, null];
  const saleRegister = recent?.items.find((session) => session.number === sale.sessionNumber)?.registerCode;
  const openSessions = (open?.items ?? []).filter(
    (session) => saleRegister === undefined || session.registerCode === saleRegister,
  );
  const sessionOptions = openSessions.map((session) => ({
    value: session.id,
    label: `${session.registerCode} · ${session.number} · ${session.cashierName}`,
  }));
  const saleSession = openSessions.find((session) => session.number === sale.sessionNumber);
  const defaultSession = saleSession?.id ?? openSessions[0]?.id;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Venta ${sale.number}`}
        description={`Turno ${sale.sessionNumber} · ${formatDateTime(sale.createdAt)}`}
        back={{ href: '/pos/ventas', label: 'Ventas' }}
        badge={<StatusBadge map={STEP_STATUS} value={sale.status} />}
        actions={
          canSell && (
            <div className="flex flex-wrap gap-2">
              {sale.status === 'pending' && (
                <ActionButton
                  label="Reintentar"
                  variant="outline"
                  request={{ api: 'erp', path: `${path}/retry`, noBody: true }}
                  success="Venta completada"
                />
              )}
              {returnable && sessionOptions.length === 0 && (
                <span className="self-center text-xs text-muted-foreground">
                  Abre un turno en la caja {saleRegister ?? ''} para anular o devolver.
                </span>
              )}
              {returnable &&
                sessionOptions.length > 0 &&
                saleSession !== undefined &&
                sale.returns.length === 0 && (
                  <ActionButton
                    label="Anular"
                    variant="destructive"
                    title="Anular la venta"
                    description="Solo en el turno de la venta: devuelve todo por el mismo medio y emite la nota de crédito total."
                    request={{ api: 'erp', path: `${path}/returns`, body: { kind: 'void' } }}
                    fields={returnFields(sale, sessionOptions, defaultSession).slice(0, 2)}
                    success="Venta anulada"
                  />
                )}
              {returnable && sessionOptions.length > 0 && (
                <ActionButton
                  label="Devolución"
                  variant="outline"
                  title="Devolver productos"
                  description="El stock reingresa al costo de salida y se emite una nota de crédito por lo devuelto."
                  request={{ api: 'erp', path: `${path}/returns`, body: { kind: 'return' } }}
                  fields={returnFields(sale, sessionOptions, defaultSession)}
                  success="Devolución registrada"
                />
              )}
            </div>
          )
        }
      />
      <Section title="Venta">
        <DetailList
          columns={3}
          items={[
            [
              'Cliente',
              `${sale.customer.name} (${sale.customer.documentType.toUpperCase()} ${sale.customer.documentNumber})`,
            ],
            ['Comprobante', labelOf(DOC_TYPE, sale.invoiceKind)],
            ['Total', formatMoney(sale.totalCents)],
            ['Vuelto', formatMoney(sale.changeCents)],
            [
              'Pedido de venta',
              <Link
                key="so"
                href={`/ventas/${sale.salesOrderId}`}
                className="underline-offset-4 hover:underline"
              >
                Ver pedido
              </Link>,
            ],
            sale.lastError !== null && ['Pendiente por', sale.lastError],
          ]}
        />
      </Section>
      <Section title="Productos">
        <RecordTable
          rows={sale.lines}
          rowKey={(line) => line.salesOrderLineId}
          empty="Sin líneas."
          columns={[
            {
              header: 'Producto',
              cell: (line) => (
                <div className="grid">
                  <span className="font-mono text-xs">{line.sku}</span>
                  <span>{line.description}</span>
                </div>
              ),
            },
            { header: 'Cant.', align: 'right', cell: (line) => line.quantity },
            { header: 'Devueltas', align: 'right', cell: (line) => line.quantityReturned || '—' },
            { header: 'Precio', align: 'right', cell: (line) => formatMoney(line.unitPriceCents) },
            { header: 'Descuento', align: 'right', cell: (line) => formatMoney(line.discountCents) },
            { header: 'IGV', align: 'right', cell: (line) => formatMoney(line.taxCents) },
            { header: 'Total', align: 'right', cell: (line) => formatMoney(line.totalCents) },
          ]}
        />
      </Section>
      <Section title="Cobros">
        <RecordTable
          rows={sale.payments}
          rowKey={(payment) => payment.id}
          empty="Sin cobros."
          columns={[
            { header: 'Medio', cell: (payment) => mediumText(payment.medium, payment.provider) },
            { header: 'Monto', align: 'right', cell: (payment) => formatMoney(payment.amountCents) },
            {
              header: 'Recibido',
              align: 'right',
              cell: (payment) => (payment.tenderedCents === null ? '—' : formatMoney(payment.tenderedCents)),
            },
            {
              header: 'Operación',
              cell: (payment) =>
                [payment.operationNumber, payment.cardBrand, payment.cardLast4 && `•••• ${payment.cardLast4}`]
                  .filter(Boolean)
                  .join(' · ') || '—',
            },
          ]}
        />
      </Section>
      <Section title="Comprobantes">
        <RecordTable
          rows={sale.invoices}
          rowKey={(invoice) => invoice.id}
          empty="Sin comprobantes todavía."
          columns={[
            {
              header: 'Número',
              cell: (invoice) => (
                <Link
                  href={`/facturacion/${invoice.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {invoice.number}
                </Link>
              ),
            },
            { header: 'Tipo', cell: (invoice) => labelOf(DOC_TYPE, invoice.docType) },
            { header: 'Total', align: 'right', cell: (invoice) => formatMoney(invoice.totalCents) },
            {
              header: 'Estado',
              cell: (invoice) => <StatusBadge map={BILLING_STATUS} value={invoice.status} />,
            },
          ]}
        />
      </Section>
      {sale.returns.length > 0 && (
        <Section title="Anulaciones y devoluciones">
          <RecordTable
            rows={sale.returns}
            rowKey={(item) => item.id}
            empty=""
            columns={[
              { header: 'Número', cell: (item) => <span className="font-mono text-xs">{item.number}</span> },
              { header: 'Tipo', cell: (item) => <StatusBadge map={RETURN_KIND} value={item.kind} /> },
              { header: 'Monto', align: 'right', cell: (item) => formatMoney(item.amountCents) },
            ]}
          />
        </Section>
      )}
    </div>
  );
}

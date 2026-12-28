import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@commerce/ui/components/badge';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { sellableVariantOptions } from '@/features/products/variant-options';
import { QUOTE_STATUS, type QuoteView, SHIP_TO_FIELDS, quoteFields } from '@/features/sales/b2b';
import { formatDate, formatMoney, formatPercent } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Cotización' };

export default async function QuotePage({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const user = await requirePermission('erp:sales.read');
  const { id } = await params;
  const quote = await loadOrNotFound(() =>
    apiFetch<QuoteView>('erp', `/sales/quotes/${encodeURIComponent(id)}`),
  );
  if (quote === null) notFound();
  const canWrite = hasPermission(user.permissions, 'erp:sales.write');
  const draft = quote.status === 'draft';
  const variants = canWrite && draft ? await sellableVariantOptions() : [];
  const path = `/sales/quotes/${quote.id}`;
  const version = { version: quote.version };
  const open = ['draft', 'pending_approval', 'sent'].includes(quote.status);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/ventas/cotizaciones', label: 'Cotizaciones' }}
        title={`Cotización ${quote.number}`}
        badge={<StatusBadge map={QUOTE_STATUS} value={quote.status} />}
        description={`${quote.customerName} · RUC ${quote.customerDocument} · válida hasta el ${formatDate(quote.validUntil)}`}
        actions={
          <>
            <Link href={`/ventas/clientes/${quote.customerId}`} className="self-center text-sm underline">
              Cliente
            </Link>
            {quote.convertedSalesOrderId && (
              <Link href={`/ventas/${quote.convertedSalesOrderId}`} className="self-center text-sm underline">
                Pedido de venta
              </Link>
            )}
            {quote.approvalRequestId && quote.status === 'pending_approval' && (
              <Link
                href={`/aprobaciones/${quote.approvalRequestId}`}
                className="self-center text-sm underline"
              >
                Aprobación
              </Link>
            )}
            {canWrite && draft && (
              <>
                <ActionButton
                  label="Editar"
                  variant="outline"
                  title={`Editar ${quote.number}`}
                  request={{ api: 'erp', method: 'PUT', path, body: version }}
                  fields={quoteFields(variants, quote)}
                  success="Cotización actualizada"
                />
                <ActionButton
                  label="Enviar"
                  request={{ api: 'erp', path: `${path}/submit`, body: version }}
                  confirm={{
                    title: '¿Enviar la cotización?',
                    description: 'Si el descuento supera la política, pasa antes por aprobación.',
                  }}
                  success="Cotización enviada"
                />
              </>
            )}
            {canWrite && quote.status === 'sent' && (
              <ActionButton
                label="Aceptar"
                title="El cliente acepta"
                description="Se crea el pedido de venta directa con control de crédito y se reserva el stock."
                request={{ api: 'erp', path: `${path}/accept`, body: version, idempotent: true }}
                fields={SHIP_TO_FIELDS}
                success="Pedido de venta creado"
                redirect="/ventas/{salesOrderId}"
              />
            )}
            {canWrite && open && (
              <ActionButton
                label="Rechazar"
                variant="destructive"
                title="Rechazar la cotización"
                request={{ api: 'erp', path: `${path}/reject`, body: version }}
                fields={[
                  {
                    name: 'reason',
                    label: 'Motivo',
                    kind: 'textarea',
                    required: true,
                    minLength: 3,
                    maxLength: 250,
                  },
                ]}
                success="Cotización rechazada"
              />
            )}
          </>
        }
      />
      {quote.statusReason && <p className="text-sm text-muted-foreground">Motivo: {quote.statusReason}</p>}
      <Section title="Líneas">
        <RecordTable
          rows={quote.lines}
          rowKey={(line) => line.id}
          columns={[
            { header: 'SKU', cell: (line) => <span className="font-mono text-xs">{line.sku}</span> },
            {
              header: 'Descripción',
              cell: (line) => (
                <span>
                  {line.description}{' '}
                  {line.belowMinimum && <Badge variant="destructive">Bajo el mínimo</Badge>}
                </span>
              ),
            },
            { header: 'Cantidad', align: 'right', cell: (line) => line.quantity },
            {
              header: 'Precio de lista',
              align: 'right',
              cell: (line) => formatMoney(line.listUnitPriceCents),
            },
            {
              header: 'Descuento',
              align: 'right',
              cell: (line) =>
                line.discountBasisPoints > 0 ? formatPercent(line.discountBasisPoints / 100) : '—',
            },
            { header: 'Precio', align: 'right', cell: (line) => formatMoney(line.unitPriceCents) },
            { header: 'Total', align: 'right', cell: (line) => formatMoney(line.totalCents) },
          ]}
          footer={
            <DetailList
              columns={4}
              items={[
                ['Subtotal de lista', formatMoney(quote.totals.subtotalCents)],
                ['Descuento', formatMoney(-quote.totals.discountCents)],
                ['IGV incluido', formatMoney(quote.totals.taxCents)],
                ['Total', formatMoney(quote.totals.totalCents)],
              ]}
            />
          }
        />
      </Section>
      {quote.terms && (
        <Section title="Condiciones">
          <p className="text-sm whitespace-pre-line">{quote.terms}</p>
        </Section>
      )}
    </div>
  );
}

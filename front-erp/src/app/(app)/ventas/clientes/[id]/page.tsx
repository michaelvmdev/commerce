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
import {
  CREDIT_STATUS,
  CUSTOMER_STATUS,
  type CustomerView,
  QUOTE_STATUS,
  type QuoteRow,
  creditRequestFields,
  customerFields,
  quoteFields,
} from '@/features/sales/b2b';
import { formatDate, formatMoney } from '@/lib/format';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Cliente de venta directa' };

export default async function B2bCustomerPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:sales.read');
  const { id } = await params;
  const customer = await loadOrNotFound(() =>
    apiFetch<CustomerView>('erp', `/sales/customers/${encodeURIComponent(id)}`),
  );
  if (customer === null) notFound();
  const canWrite = hasPermission(user.permissions, 'erp:sales.write');
  const [quotes, variants] = await Promise.all([
    apiFetch<Page<QuoteRow>>('erp', withQuery('/sales/quotes', { customerId: customer.id, pageSize: 20 })),
    canWrite && customer.status !== 'blocked' ? sellableVariantOptions() : [],
  ]);
  const path = `/sales/customers/${customer.id}`;
  const version = { version: customer.version };
  const credit = customer.credit;
  const blocked = customer.status === 'blocked';

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/ventas/clientes', label: 'Clientes de venta directa' }}
        title={customer.legalName}
        badge={
          <>
            <StatusBadge map={CUSTOMER_STATUS} value={customer.status} />
            {credit && <StatusBadge map={CREDIT_STATUS} value={credit.status} />}
          </>
        }
        description={`RUC ${customer.documentNumber}${customer.tradeName ? ` · ${customer.tradeName}` : ''}`}
        actions={
          canWrite && (
            <>
              {!blocked && (
                <ActionButton
                  label="Nueva cotización"
                  request={{ api: 'erp', path: '/sales/quotes', body: { customerId: customer.id } }}
                  fields={quoteFields(variants)}
                  success="Cotización creada"
                  redirect="/ventas/cotizaciones/{id}"
                />
              )}
              <ActionButton
                label="Editar"
                variant="outline"
                title="Editar cliente"
                request={{ api: 'erp', method: 'PUT', path, body: version }}
                fields={customerFields(customer)}
                success="Cliente actualizado"
              />
              {!credit?.request && !blocked && (
                <ActionButton
                  label={credit ? 'Cambiar crédito' : 'Pedir crédito'}
                  variant="outline"
                  title="Solicitud de línea de crédito"
                  description="La aprueba administración en Aprobaciones; mientras tanto rige la línea actual."
                  request={{ api: 'erp', path: `${path}/credit-requests`, body: version }}
                  fields={creditRequestFields(credit)}
                  success="Solicitud enviada a aprobación"
                />
              )}
              {credit?.status === 'active' && (
                <ActionButton
                  label="Suspender crédito"
                  variant="outline"
                  request={{ api: 'erp', path: `${path}/credit/suspend`, body: version }}
                  fields={[{ name: 'reason', label: 'Motivo', kind: 'textarea', maxLength: 250 }]}
                  confirm={{
                    title: '¿Suspender el crédito?',
                    description: 'Los pedidos nuevos van al contado.',
                  }}
                  success="Crédito suspendido"
                />
              )}
              <ActionButton
                label={blocked ? 'Desbloquear' : 'Bloquear'}
                variant={blocked ? 'outline' : 'destructive'}
                request={{ api: 'erp', path: `${path}/block`, body: { ...version, blocked: !blocked } }}
                confirm={{
                  title: blocked ? '¿Desbloquear al cliente?' : '¿Bloquear al cliente?',
                  description: blocked ? 'Podrá volver a cotizar y comprar.' : 'No podrá cotizar ni comprar.',
                }}
                success={blocked ? 'Cliente desbloqueado' : 'Cliente bloqueado'}
              />
            </>
          )
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Datos">
          <DetailList
            columns={2}
            items={[
              ['Domicilio fiscal', customer.fiscalAddress],
              ['Ubigeo', customer.ubigeoCode],
              ['Correo', customer.email],
              ['Teléfono', customer.phone],
              ['Agente de retención', customer.isWithholdingAgent ? 'Sí' : 'No'],
              ['Buen contribuyente', customer.isGoodTaxpayer ? 'Sí' : 'No'],
              ['Cotizaciones abiertas', customer.openQuotes],
              ['Pedidos abiertos', customer.openOrders],
            ]}
          />
        </Section>
        <Section title="Crédito">
          <DetailList
            columns={2}
            items={[
              [
                'Línea',
                credit?.status === 'active'
                  ? `${formatMoney(credit.limitCents)} a ${credit.termsDays} días`
                  : 'Al contado',
              ],
              ['Disponible', formatMoney(customer.creditUse.availableCents)],
              ['Exposición', formatMoney(customer.creditUse.exposureCents)],
              [
                'Vencido',
                customer.creditUse.overdueCents > 0
                  ? `${formatMoney(customer.creditUse.overdueCents)} desde ${formatDate(customer.creditUse.oldestOverdueOn)}`
                  : 'Nada',
              ],
              credit?.reviewOn ? ['Revisar el', formatDate(credit.reviewOn)] : null,
              credit?.request
                ? [
                    'Solicitud en curso',
                    <Link
                      key="request"
                      href={`/aprobaciones/${credit.request.approvalRequestId}`}
                      className="underline"
                    >
                      {formatMoney(credit.request.limitCents)} a {credit.request.termsDays} días
                    </Link>,
                  ]
                : null,
            ]}
          />
        </Section>
      </div>
      <Section title="Contactos">
        <RecordTable
          rows={customer.contacts}
          rowKey={(contact) => contact.id ?? contact.name}
          empty="Sin contactos."
          columns={[
            {
              header: 'Nombre',
              cell: (contact) => (
                <span>
                  {contact.name} {contact.isPrimary && <Badge variant="outline">Principal</Badge>}
                </span>
              ),
            },
            { header: 'Cargo', cell: (contact) => contact.role ?? '—' },
            { header: 'Correo', cell: (contact) => contact.email ?? '—' },
            { header: 'Teléfono', cell: (contact) => contact.phone ?? '—' },
          ]}
        />
      </Section>
      <Section title="Cotizaciones">
        <RecordTable
          rows={quotes.items}
          rowKey={(quote) => quote.id}
          empty="Sin cotizaciones."
          columns={[
            {
              header: 'Cotización',
              cell: (quote) => (
                <Link
                  href={`/ventas/cotizaciones/${quote.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {quote.number}
                </Link>
              ),
            },
            { header: 'Estado', cell: (quote) => <StatusBadge map={QUOTE_STATUS} value={quote.status} /> },
            { header: 'Válida hasta', cell: (quote) => formatDate(quote.validUntil) },
            { header: 'Total', align: 'right', cell: (quote) => formatMoney(quote.totalCents) },
          ]}
        />
      </Section>
    </div>
  );
}

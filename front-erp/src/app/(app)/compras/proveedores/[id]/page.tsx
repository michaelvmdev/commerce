import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  BANK_ACCOUNT_FIELDS,
  BANK_ACCOUNT_KIND,
  ORDER_STATUS,
  type OrderRow,
  PARTY_DOCUMENT,
  SUPPLIER_KIND,
  SUPPLIER_STATUS,
  type Supplier,
  VERIFICATION_STATUS,
  supplierFields,
} from '@/features/purchasing/purchasing';
import { formatDate, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Proveedor' };

/** Estados a los que se puede pasar desde cada uno (igual que el dominio de `purchasing`). */
const NEXT_STATUS: Record<string, readonly string[]> = {
  prospect: ['active', 'inactive'],
  active: ['blocked', 'inactive'],
  blocked: ['active', 'inactive'],
  inactive: ['active'],
};
const STATUS_ACTION: Record<string, string> = {
  active: 'Activar',
  blocked: 'Bloquear',
  inactive: 'Dar de baja',
};

export default async function SupplierPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:purchasing.read');
  const { id } = await params;
  const supplier = await loadOrNotFound(() =>
    apiFetch<Supplier>('erp', `/purchasing/suppliers/${encodeURIComponent(id)}`),
  );
  if (supplier === null) notFound();
  const orders = await apiFetch<Page<OrderRow>>(
    'erp',
    withQuery('/purchasing/orders', { supplierId: supplier.id, pageSize: 10 }),
  );
  const canWrite = hasPermission(user.permissions, 'erp:suppliers.write');
  const path = `/purchasing/suppliers/${supplier.id}`;
  const version = { version: supplier.version };

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/compras/proveedores', label: 'Proveedores' }}
        title={supplier.legalName}
        badge={<StatusBadge map={SUPPLIER_STATUS} value={supplier.status} />}
        description={`${labelOf(PARTY_DOCUMENT, supplier.documentType)} ${supplier.documentNumber} · ${labelOf(SUPPLIER_KIND, supplier.kind)}`}
        actions={
          canWrite && (
            <>
              {(NEXT_STATUS[supplier.status] ?? []).map((status) => (
                <ActionButton
                  key={status}
                  label={STATUS_ACTION[status] ?? status}
                  variant={status === 'active' ? 'default' : 'outline'}
                  request={{
                    api: 'erp',
                    method: 'PUT',
                    path: `${path}/status`,
                    body: { ...version, status },
                  }}
                  confirm={{
                    title: `¿${STATUS_ACTION[status]} a ${supplier.legalName}?`,
                    description:
                      status === 'active'
                        ? 'Se le podrá comprar y pagar.'
                        : 'No se le podrá comprar ni pagar mientras siga así.',
                  }}
                  success="Estado actualizado"
                />
              ))}
              <ActionButton
                label="Editar"
                variant="outline"
                title={`Editar ${supplier.legalName}`}
                description="El documento no cambia. Los contactos se reemplazan por los de este formulario."
                request={{ api: 'erp', method: 'PUT', path, body: version }}
                fields={supplierFields(supplier)}
                success="Proveedor actualizado"
              />
            </>
          )
        }
      />
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            ['Nombre comercial', supplier.tradeName ?? '—'],
            ['País', supplier.country],
            ['Domicilio fiscal', supplier.fiscalAddress ?? '—'],
            ['Ubigeo', supplier.ubigeoCode ?? '—'],
            ['Moneda', supplier.currency],
            ['Plazo de pago', supplier.paymentTermsDays ? `${supplier.paymentTermsDays} días` : 'Contado'],
            ['Correo', supplier.email ?? '—'],
            ['Teléfono', supplier.phone ?? '—'],
            ['Sitio web', supplier.website ?? '—'],
            [
              'Condición tributaria',
              [
                supplier.isGoodTaxpayer && 'Buen contribuyente',
                supplier.isPerceptionAgent && 'Agente de percepción',
                supplier.isWithholdingAgent && 'Agente de retención',
              ]
                .filter(Boolean)
                .join(' · ') || '—',
            ],
            ['Registrado', formatDate(supplier.createdAt)],
            supplier.notes !== null && ['Notas', supplier.notes],
          ]}
        />
      </Section>
      <Section title="Contactos">
        <RecordTable
          rows={supplier.contacts}
          rowKey={(contact) => contact.id}
          empty="Sin contactos."
          columns={[
            {
              header: 'Nombre',
              cell: (contact) => (
                <span>
                  {contact.name}
                  {contact.isPrimary && (
                    <span className="ml-2 text-xs text-muted-foreground">(principal)</span>
                  )}
                </span>
              ),
            },
            { header: 'Cargo', cell: (contact) => contact.role ?? '—' },
            { header: 'Correo', cell: (contact) => contact.email ?? '—' },
            { header: 'Teléfono', cell: (contact) => contact.phone ?? '—' },
          ]}
        />
      </Section>
      <Section
        title="Cuentas bancarias"
        description="Cada cuenta nueva la verifica otra persona (con 2FA) antes de que se le pague."
        actions={
          canWrite && (
            <ActionButton
              label="Agregar cuenta"
              variant="outline"
              title="Nueva cuenta bancaria"
              description="Queda por verificar: confirma los datos con el proveedor por el teléfono registrado."
              request={{ api: 'erp', path: `${path}/bank-accounts`, body: version }}
              fields={BANK_ACCOUNT_FIELDS}
              success="Cuenta registrada; espera su verificación"
            />
          )
        }
      >
        <RecordTable
          rows={supplier.bankAccounts}
          rowKey={(account) => account.id}
          empty="Sin cuentas bancarias."
          columns={[
            {
              header: 'Banco',
              cell: (account) => `${account.bankName} · ${labelOf(BANK_ACCOUNT_KIND, account.kind)}`,
            },
            {
              header: 'Cuenta',
              cell: (account) => (
                <div className="grid font-mono text-xs">
                  <span>
                    {account.currency} {account.accountNumber}
                  </span>
                  {account.cci && <span className="text-muted-foreground">CCI {account.cci}</span>}
                </div>
              ),
            },
            { header: 'Titular', cell: (account) => account.holderName },
            {
              header: 'Verificación',
              cell: (account) => (
                <span className="flex flex-wrap gap-1">
                  <StatusBadge map={VERIFICATION_STATUS} value={account.verificationStatus} />
                  {!account.isActive && <StatusBadge map={{ no: ['Inactiva', 'outline'] }} value="no" />}
                </span>
              ),
            },
            {
              header: '',
              cell: (account) =>
                canWrite &&
                account.isActive &&
                account.verificationStatus !== 'pending' && (
                  <ActionButton
                    label="Desactivar"
                    variant="ghost"
                    size="sm"
                    request={{
                      api: 'erp',
                      path: `${path}/bank-accounts/${account.id}/deactivate`,
                      body: version,
                    }}
                    confirm={{
                      title: '¿Desactivar la cuenta?',
                      description:
                        'No se le pagará a esta cuenta; volver a usarla exige registrarla y verificarla.',
                    }}
                    success="Cuenta desactivada"
                  />
                ),
            },
          ]}
        />
      </Section>
      <Section
        title="Órdenes de compra recientes"
        actions={
          <Link
            href={`/compras?q=${encodeURIComponent(supplier.documentNumber)}`}
            className="text-sm underline"
          >
            Ver todas
          </Link>
        }
      >
        <RecordTable
          rows={orders.items}
          rowKey={(order) => order.id}
          empty="Todavía no hay órdenes."
          columns={[
            {
              header: 'Orden',
              cell: (order) => (
                <Link href={`/compras/${order.id}`} className="underline-offset-4 hover:underline">
                  {order.number}
                </Link>
              ),
            },
            { header: 'Almacén', cell: (order) => order.warehouse.code },
            { header: 'Estado', cell: (order) => <StatusBadge map={ORDER_STATUS} value={order.status} /> },
            {
              header: 'Total',
              align: 'right',
              cell: (order) => formatMoney(order.totalCents, order.currency),
            },
          ]}
        />
      </Section>
    </div>
  );
}

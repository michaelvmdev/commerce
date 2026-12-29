import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  OPEN_SESSION_FIELDS,
  type Register,
  SESSION_STATUS,
  type SessionRow,
  registerFields,
} from '@/features/pos/pos';
import { formatDateTime, formatMoney } from '@/lib/format';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr, loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Caja' };

interface Warehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
}

export default async function RegisterPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:pos.read');
  const canManage = hasPermission(user.permissions, 'erp:pos.manage');
  const canSell = hasPermission(user.permissions, 'erp:pos.sell');
  const { id } = await params;
  const register = await loadOrNotFound(() => apiFetch<Register>('erp', `/pos/registers/${id}`));
  if (register === null) notFound();
  const [sessions, warehouses] = await Promise.all([
    apiFetch<Page<SessionRow>>('erp', withQuery('/pos/sessions', { registerId: register.id, pageSize: 20 })),
    canManage ? loadOr(() => apiFetch<Warehouse[]>('erp', '/inventory/warehouses'), []) : [],
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title={register.name}
        description={`${register.code} · almacén ${register.warehouse.code}`}
        back={{ href: '/pos', label: 'Cajas' }}
        badge={register.isActive ? 'Activa' : 'Inactiva'}
        actions={
          <div className="flex flex-wrap gap-2">
            {register.openSession !== null && (
              <Link
                href={`/pos/turnos/${register.openSession.id}`}
                className="self-center text-sm underline-offset-4 hover:underline"
              >
                Turno {register.openSession.number}
              </Link>
            )}
            {canSell && register.isActive && register.openSession === null && (
              <ActionButton
                label="Abrir turno"
                title={`Abrir turno en ${register.name}`}
                description={`Abre con ${formatMoney(register.cashOnHandCents)} que dejó el turno anterior.`}
                request={{ api: 'erp', path: `/pos/registers/${register.id}/sessions` }}
                fields={OPEN_SESSION_FIELDS}
                redirect="/pos/turnos/{id}/vender"
                success="Turno abierto"
              />
            )}
            {canManage && (
              <ActionButton
                label="Editar"
                variant="outline"
                title={`Editar ${register.name}`}
                request={{
                  api: 'erp',
                  method: 'PUT',
                  path: `/pos/registers/${register.id}`,
                  body: { version: register.version, priceListId: register.priceListId },
                }}
                fields={registerFields(
                  warehouses
                    .filter((warehouse) => warehouse.isActive)
                    .map((warehouse) => ({
                      value: warehouse.id,
                      label: `${warehouse.code} · ${warehouse.name}`,
                    })),
                  register,
                )}
                success="Caja guardada"
              />
            )}
          </div>
        }
      />
      <Section title="Caja">
        <DetailList
          columns={3}
          items={[
            ['Almacén', `${register.warehouse.code} · ${register.warehouse.name}`],
            ['Lista de precios', register.priceListId === null ? 'DEFAULT' : register.priceListId],
            ['Efectivo en caja', formatMoney(register.cashOnHandCents)],
          ]}
        />
      </Section>
      <Section title="Turnos recientes">
        <RecordTable
          rows={sessions.items}
          rowKey={(session) => session.id}
          empty="Todavía no hubo turnos."
          columns={[
            {
              header: 'Turno',
              cell: (session) => (
                <Link
                  href={`/pos/turnos/${session.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {session.number}
                </Link>
              ),
            },
            { header: 'Cajero', cell: (session) => session.cashierName },
            { header: 'Abierto', cell: (session) => formatDateTime(session.openedAt) },
            { header: 'Cerrado', cell: (session) => formatDateTime(session.closedAt) },
            {
              header: 'Diferencia',
              align: 'right',
              cell: (session) =>
                session.differenceCents === null ? '—' : formatMoney(session.differenceCents),
            },
            {
              header: 'Estado',
              cell: (session) => <StatusBadge map={SESSION_STATUS} value={session.status} />,
            },
          ]}
        />
      </Section>
    </div>
  );
}

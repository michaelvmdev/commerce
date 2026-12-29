import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { OPEN_SESSION_FIELDS, type Register, posTabs, registerFields } from '@/features/pos/pos';
import { formatMoney } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Punto de venta' };

const ACTIVE = { true: ['Activa', 'success'], false: ['Inactiva', 'outline'] } as const;

interface Warehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
}

export default async function RegistersPage() {
  const user = await requirePermission('erp:pos.read');
  const canManage = hasPermission(user.permissions, 'erp:pos.manage');
  const canSell = hasPermission(user.permissions, 'erp:pos.sell');
  const [registers, warehouses] = await Promise.all([
    apiFetch<Register[]>('erp', '/pos/registers'),
    canManage ? loadOr(() => apiFetch<Warehouse[]>('erp', '/inventory/warehouses'), []) : [],
  ]);
  const warehouseOptions = warehouses
    .filter((warehouse) => warehouse.isActive)
    .map((warehouse) => ({ value: warehouse.id, label: `${warehouse.code} · ${warehouse.name}` }));

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Punto de venta"
        description="Cajas de la tienda física: turnos con arqueo ciego, ventas POS- con boleta o factura y cobros en efectivo, tarjeta o billetera registrados a mano."
        actions={
          canManage && (
            <ActionButton
              label="Nueva caja"
              title="Nueva caja"
              request={{ api: 'erp', path: '/pos/registers' }}
              fields={registerFields(warehouseOptions)}
              redirect="/pos/cajas/{id}"
              success="Caja creada"
            />
          )
        }
      />
      <LinkTabs label="Punto de venta" tabs={posTabs('registers')} />
      <RecordTable
        rows={registers}
        rowKey={(register) => register.id}
        empty="Todavía no hay cajas."
        columns={[
          {
            header: 'Caja',
            cell: (register) => (
              <div className="grid">
                <Link
                  href={`/pos/cajas/${register.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {register.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{register.code}</span>
              </div>
            ),
          },
          {
            header: 'Almacén',
            cell: (register) => `${register.warehouse.code} · ${register.warehouse.name}`,
          },
          {
            header: 'Efectivo en caja',
            align: 'right',
            cell: (register) => formatMoney(register.cashOnHandCents),
          },
          {
            header: 'Turno',
            cell: (register) =>
              register.openSession ? (
                <Link
                  href={`/pos/turnos/${register.openSession.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {register.openSession.number} · {register.openSession.cashierName}
                </Link>
              ) : (
                <span className="text-muted-foreground">Sin turno abierto</span>
              ),
          },
          {
            header: 'Estado',
            cell: (register) => <StatusBadge map={ACTIVE} value={String(register.isActive)} />,
          },
          {
            header: '',
            cell: (register) =>
              canSell &&
              register.isActive &&
              register.openSession === null && (
                <ActionButton
                  label="Abrir turno"
                  size="sm"
                  title={`Abrir turno en ${register.name}`}
                  description={`Abre con ${formatMoney(register.cashOnHandCents)} que dejó el turno anterior.`}
                  request={{ api: 'erp', path: `/pos/registers/${register.id}/sessions` }}
                  fields={OPEN_SESSION_FIELDS}
                  redirect="/pos/turnos/{id}/vender"
                  success="Turno abierto"
                />
              ),
          },
        ]}
      />
    </div>
  );
}

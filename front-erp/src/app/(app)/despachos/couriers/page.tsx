import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { carrierFields } from '@/features/sales/forms';
import type { Carrier } from '@/features/sales/types';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Couriers' };

const ACTIVE = { true: ['Activo', 'success'], false: ['Inactivo', 'outline'] } as const;

export default async function CarriersPage() {
  const user = await requirePermission('erp:shipping.write');
  const canManage = hasPermission(user.permissions, 'erp:settings.manage');
  const carriers = await apiFetch<Carrier[]>('erp', '/sales/carriers');

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/despachos', label: 'Despachos' }}
        title="Couriers"
        description="Empresas de reparto con las que se despacha; el enlace de seguimiento se arma con la guía."
        actions={
          canManage && (
            <ActionButton
              label="Nuevo courier"
              request={{ api: 'erp', path: '/sales/carriers' }}
              fields={carrierFields()}
              success="Courier creado"
            />
          )
        }
      />
      <RecordTable
        rows={carriers}
        rowKey={(row) => row.id}
        empty="Sin couriers: los despachos salen como reparto propio."
        columns={[
          { header: 'Código', cell: (row) => <span className="font-mono text-xs">{row.code}</span> },
          { header: 'Nombre', cell: (row) => row.name },
          {
            header: 'Seguimiento',
            cell: (row) => <span className="text-xs break-all">{row.trackingUrlTemplate ?? '—'}</span>,
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={ACTIVE} value={String(row.isActive)} /> },
          {
            header: '',
            align: 'right',
            cell: (row) =>
              canManage && (
                <ActionButton
                  label="Editar"
                  variant="ghost"
                  title={`Editar ${row.name}`}
                  request={{ api: 'erp', method: 'PUT', path: `/sales/carriers/${row.id}` }}
                  fields={carrierFields(row)}
                  success="Courier actualizado"
                />
              ),
          },
        ]}
      />
    </div>
  );
}

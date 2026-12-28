import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  LOCATION_FIELDS,
  LOCATION_KIND,
  WAREHOUSE_KIND,
  type Warehouse,
  warehouseFields,
} from '@/features/inventory/inventory';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Almacenes' };

const ACTIVE = { yes: ['Activo', 'success'], no: ['Inactivo', 'outline'] } as const;

export default async function WarehousesPage() {
  const user = await requirePermission('erp:inventory.read');
  const canManage = hasPermission(user.permissions, 'erp:settings.manage');
  const warehouses = await apiFetch<Warehouse[]>('erp', '/inventory/warehouses');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Almacenes"
        description="Almacenes y ubicaciones. Los que venden en línea suman su stock a la tienda, menos el colchón."
        actions={
          canManage && (
            <ActionButton
              label="Nuevo almacén"
              title="Nuevo almacén"
              description="Nace con las ubicaciones GENERAL (por defecto) y CUARENTENA."
              request={{ api: 'erp', path: '/inventory/warehouses' }}
              fields={warehouseFields()}
              success="Almacén creado"
            />
          )
        }
      />
      {warehouses.length === 0 && <p className="text-sm text-muted-foreground">Todavía no hay almacenes.</p>}
      {warehouses.map((warehouse) => (
        <Section
          key={warehouse.id}
          title={`${warehouse.code} · ${warehouse.name}`}
          description={[
            labelOf(WAREHOUSE_KIND, warehouse.kind),
            warehouse.sellsOnline
              ? `vende en línea (colchón ${warehouse.onlineBufferUnits} u.)`
              : 'no vende en línea',
            `prioridad ${warehouse.priority}`,
            warehouse.ubigeoCode && `ubigeo ${warehouse.ubigeoCode}`,
            warehouse.address,
          ]
            .filter(Boolean)
            .join(' · ')}
          actions={
            <span className="flex gap-2">
              <StatusBadge map={ACTIVE} value={warehouse.isActive ? 'yes' : 'no'} />
              {canManage && (
                <>
                  <ActionButton
                    label="Editar"
                    variant="outline"
                    title={`Editar ${warehouse.code}`}
                    description="Cambiar la venta en línea, el colchón o el estado recalcula el stock de la tienda."
                    request={{ api: 'erp', method: 'PUT', path: `/inventory/warehouses/${warehouse.id}` }}
                    fields={warehouseFields(warehouse)}
                    success="Almacén actualizado"
                  />
                  <ActionButton
                    label="Agregar ubicación"
                    variant="outline"
                    request={{ api: 'erp', path: `/inventory/warehouses/${warehouse.id}/locations` }}
                    fields={LOCATION_FIELDS}
                    success="Ubicación creada"
                  />
                </>
              )}
            </span>
          }
        >
          <RecordTable
            rows={warehouse.locations}
            rowKey={(location) => location.id}
            columns={[
              {
                header: 'Ubicación',
                cell: (location) => (
                  <span className="font-mono text-xs">
                    {location.code}
                    {location.isDefault && (
                      <span className="ml-2 font-sans text-muted-foreground">(por defecto)</span>
                    )}
                  </span>
                ),
              },
              { header: 'Nombre', cell: (location) => location.name ?? '—' },
              { header: 'Tipo', cell: (location) => labelOf(LOCATION_KIND, location.kind) },
              {
                header: 'Estado',
                cell: (location) => <StatusBadge map={ACTIVE} value={location.isActive ? 'yes' : 'no'} />,
              },
            ]}
          />
        </Section>
      ))}
    </div>
  );
}

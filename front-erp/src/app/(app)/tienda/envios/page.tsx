import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ACTIVE,
  ACTIVE_F,
  METHOD_KIND,
  type ShippingMethod,
  type ShippingZoneRow,
  methodFields,
  zoneFields,
} from '@/features/store/shipping/shipping';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Envíos de la tienda' };

export default async function ShippingPage() {
  await requirePermission('ecommerce:shipping_rates.write');
  const [methods, zones] = await Promise.all([
    apiFetch<ShippingMethod[]>('store', '/backoffice/shipping/methods'),
    apiFetch<ShippingZoneRow[]>('store', '/backoffice/shipping/zones'),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Envíos de la tienda"
        description="Cotización en el checkout: el destino (Ubigeo) cae en una zona, y la zona tiene una tarifa por método con su plazo en días hábiles. El despacho físico se hace en el ERP."
      />
      <Section
        title="Métodos de envío"
        description="Lo que el cliente elige en el checkout. El código y el tipo no cambian una vez creados."
        actions={
          <ActionButton
            label="Nuevo método"
            title="Nuevo método de envío"
            request={{ api: 'store', path: '/backoffice/shipping/methods' }}
            fields={methodFields()}
            success="Método creado"
          />
        }
      >
        <RecordTable
          rows={methods}
          rowKey={(method) => method.id}
          empty="Todavía no hay métodos de envío."
          columns={[
            {
              header: 'Método',
              cell: (method) => (
                <div className="grid">
                  <span className="font-medium">{method.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{method.code}</span>
                </div>
              ),
            },
            { header: 'Tipo', cell: (method) => <StatusBadge map={METHOD_KIND} value={method.kind} /> },
            {
              header: 'Preparación',
              cell: (method) =>
                `${method.preparationDays === 1 ? '1 día hábil' : `${method.preparationDays} días hábiles`}${method.cutoffTime ? `, corte ${method.cutoffTime}` : ''}`,
            },
            { header: 'Orden', align: 'right', cell: (method) => method.sortOrder },
            {
              header: 'Estado',
              cell: (method) => <StatusBadge map={ACTIVE} value={String(method.isActive)} />,
            },
            {
              header: '',
              cell: (method) => (
                <ActionButton
                  label="Editar"
                  variant="outline"
                  size="sm"
                  title={`Editar ${method.name}`}
                  request={{
                    api: 'store',
                    method: 'PUT',
                    path: `/backoffice/shipping/methods/${method.id}`,
                    body: { version: method.version },
                  }}
                  fields={methodFields(method)}
                  success="Método actualizado"
                />
              ),
            },
          ]}
        />
      </Section>
      <Section
        title="Zonas"
        description="Cada zona agrupa departamentos, provincias o distritos con sus tarifas."
        actions={
          methods.length > 0 && (
            <ActionButton
              label="Nueva zona"
              title="Nueva zona de envío"
              request={{ api: 'store', path: '/backoffice/shipping/zones' }}
              fields={zoneFields(methods)}
              redirect="/tienda/envios/zonas/{id}"
              success="Zona creada"
            />
          )
        }
      >
        <RecordTable
          rows={zones}
          rowKey={(zone) => zone.id}
          empty="Todavía no hay zonas: sin zona, el checkout no ofrece envío a ese destino."
          columns={[
            {
              header: 'Zona',
              cell: (zone) => (
                <div className="grid">
                  <Link
                    href={`/tienda/envios/zonas/${zone.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {zone.name}
                  </Link>
                  <span className="font-mono text-xs text-muted-foreground">{zone.code}</span>
                </div>
              ),
            },
            { header: 'Ubigeos', align: 'right', cell: (zone) => zone.prefixCount },
            { header: 'Tarifas', align: 'right', cell: (zone) => zone.rateCount },
            { header: 'Prioridad', align: 'right', cell: (zone) => zone.priority },
            {
              header: 'Estado',
              cell: (zone) => <StatusBadge map={ACTIVE_F} value={String(zone.isActive)} />,
            },
          ]}
        />
      </Section>
    </div>
  );
}

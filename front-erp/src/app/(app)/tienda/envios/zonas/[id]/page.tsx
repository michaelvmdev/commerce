import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ACTIVE_F,
  RATE_TYPE,
  type ShippingMethod,
  type ShippingZone,
  rateRange,
  zoneFields,
} from '@/features/store/shipping/shipping';
import { formatDateTime, formatMoney } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Zona de envío' };

export default async function ShippingZonePage({ params }: { readonly params: Promise<{ id: string }> }) {
  await requirePermission('ecommerce:shipping_rates.write');
  const { id } = await params;
  const zone = await loadOrNotFound(() =>
    apiFetch<ShippingZone>('store', `/backoffice/shipping/zones/${id}`),
  );
  if (zone === null) notFound();
  const methods = await apiFetch<ShippingMethod[]>('store', '/backoffice/shipping/methods');
  const methodName = new Map(methods.map((method) => [method.id, method.name]));

  return (
    <div className="grid gap-4">
      <PageHeader
        title={zone.name}
        description={zone.description ?? undefined}
        back={{ href: '/tienda/envios', label: 'Envíos' }}
        badge={<StatusBadge map={ACTIVE_F} value={String(zone.isActive)} />}
        actions={
          <ActionButton
            label="Editar zona y tarifas"
            title={`Editar ${zone.name}`}
            description="Reemplaza los ubigeos y las tarifas de la zona."
            request={{
              api: 'store',
              method: 'PUT',
              path: `/backoffice/shipping/zones/${zone.id}`,
              body: { version: zone.version },
            }}
            fields={zoneFields(methods, zone)}
            success="Zona actualizada"
          />
        }
      />
      <Section title="Cobertura">
        <DetailList
          columns={3}
          items={[
            ['Código', zone.code],
            ['Prioridad', zone.priority],
            ['Ubigeos', zone.ubigeoPrefixes.join(', ')],
          ]}
        />
      </Section>
      <Section title="Tarifas">
        <RecordTable
          rows={zone.rates}
          rowKey={(rate, index) => `${rate.methodId}-${index}`}
          empty="Sin tarifas: la zona no ofrece ningún método."
          columns={[
            { header: 'Método', cell: (rate) => methodName.get(rate.methodId) ?? rate.methodId },
            { header: 'Tarifa', cell: (rate) => <StatusBadge map={RATE_TYPE} value={rate.type} /> },
            { header: 'Condición', cell: (rate) => rateRange(rate, formatMoney) },
            { header: 'Precio', align: 'right', cell: (rate) => formatMoney(rate.priceCents) },
            {
              header: 'Tránsito',
              cell: (rate) =>
                rate.transitDaysMin === rate.transitDaysMax
                  ? `${rate.transitDaysMin} días hábiles`
                  : `${rate.transitDaysMin} a ${rate.transitDaysMax} días hábiles`,
            },
            {
              header: 'Vigencia',
              cell: (rate) =>
                rate.validFrom === null && rate.validTo === null
                  ? 'Siempre'
                  : `${rate.validFrom ? formatDateTime(rate.validFrom) : '…'} – ${rate.validTo ? formatDateTime(rate.validTo) : '…'}`,
            },
            {
              header: 'Estado',
              cell: (rate) => <StatusBadge map={ACTIVE_F} value={String(rate.isActive)} />,
            },
          ]}
        />
      </Section>
    </div>
  );
}

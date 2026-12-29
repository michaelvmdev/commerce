import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type FlowDetail, TOPIC, TRIGGER, delayText, flowFields } from '@/features/store/marketing/marketing';
import { marketingOptions } from '@/features/store/marketing/options';
import { SendStatsList } from '@/features/store/marketing/send-stats';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Flujo de marketing' };

const EXIT_REASON: Record<string, string> = {
  purchased: 'Compró',
  cart_closed: 'Cerró el carrito',
  flow_inactive: 'Flujo desactivado',
  no_consent: 'Sin consentimiento',
  topic_disabled: 'Desactivó el tema',
  suppressed: 'Dirección suprimida',
  customer_inactive: 'Cuenta inactiva',
  coupon_unavailable: 'Cupón no disponible',
  anonymized: 'Cuenta anonimizada',
};

export default async function FlowPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('ecommerce:marketing.write');
  const { id } = await params;
  const flow = await loadOrNotFound(() => apiFetch<FlowDetail>('store', `/backoffice/marketing/flows/${id}`));
  if (flow === null) notFound();
  const options = await marketingOptions(user.permissions);
  const names = new Map(
    [...options.templates, ...options.coupons, ...options.segments].map((o) => [o.value, o.label]),
  );
  const exits = Object.entries(flow.exitReasons).filter(([, count]) => count > 0);

  return (
    <div className="grid gap-4">
      <PageHeader
        title={flow.name}
        description={`${flow.code} · ${labelOf(TRIGGER, flow.trigger)}`}
        back={{ href: '/tienda/marketing', label: 'Flujos' }}
        badge={flow.isActive ? 'Activo' : 'Inactivo'}
        actions={
          <ActionButton
            label="Editar"
            title={`Editar ${flow.name}`}
            request={{
              api: 'store',
              method: 'PUT',
              path: `/backoffice/marketing/flows/${flow.id}`,
              body: { version: flow.version },
            }}
            fields={flowFields(options, flow)}
            success="Flujo guardado"
          />
        }
      />
      <Section title="Definición">
        <DetailList
          columns={3}
          items={[
            ['Tema', labelOf(TOPIC, flow.topic)],
            ['Prioridad', flow.priority],
            ['Segmento', flow.segmentId === null ? 'Todos' : (names.get(flow.segmentId) ?? flow.segmentId)],
            flow.inactivityDays !== null && ['Días sin comprar', flow.inactivityDays],
            ['Activo desde', formatDateTime(flow.activatedAt)],
            [
              'Inscripciones',
              `${flow.enrollments.active} en curso · ${flow.enrollments.completed} completas · ${flow.enrollments.exited} salieron`,
            ],
          ]}
        />
      </Section>
      <Section title="Pasos">
        <RecordTable
          rows={flow.steps}
          rowKey={(step) => String(step.position)}
          empty="Sin pasos."
          columns={[
            { header: 'N.º', align: 'right', cell: (step) => step.position },
            { header: 'Espera', cell: (step) => delayText(step.delayMinutes) },
            { header: 'Plantilla', cell: (step) => names.get(step.templateCode) ?? step.templateCode },
            {
              header: 'Cupón personal',
              cell: (step) =>
                step.couponPromotionId === null
                  ? '—'
                  : `${names.get(step.couponPromotionId) ?? 'Promoción'}${step.couponValidDays ? `, ${step.couponValidDays} días` : ''}`,
            },
          ]}
        />
      </Section>
      <Section title="Resultados">
        <SendStatsList stats={flow.stats} />
      </Section>
      {exits.length > 0 && (
        <Section title="Salidas por motivo">
          <DetailList
            columns={3}
            items={exits.map(([reason, count]) => [EXIT_REASON[reason] ?? reason, count])}
          />
        </Section>
      )}
    </div>
  );
}

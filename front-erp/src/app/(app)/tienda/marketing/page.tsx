import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  type Flow,
  type MarketingSettings,
  TOPIC,
  TRIGGER,
  flowFields,
  marketingTabs,
} from '@/features/store/marketing/marketing';
import { marketingOptions } from '@/features/store/marketing/options';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Marketing' };

const ACTIVE = { true: ['Activo', 'success'], false: ['Inactivo', 'outline'] } as const;

export default async function FlowsPage() {
  const user = await requirePermission(['ecommerce:marketing.write', 'ecommerce:notifications.manage']);
  if (!hasPermission(user.permissions, 'ecommerce:marketing.write')) {
    const [first] = marketingTabs('templates', user.permissions);
    if (first === undefined) notFound();
    redirect(first.href);
  }
  const [flows, settings, options] = await Promise.all([
    apiFetch<Flow[]>('store', '/backoffice/marketing/flows'),
    apiFetch<MarketingSettings>('store', '/backoffice/marketing/settings'),
    marketingOptions(user.permissions),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Marketing"
        description={`Flujos automáticos por correo. Solo a quien dio su consentimiento, con baja en un clic y un tope de ${settings.weeklyCap} correos de marketing por semana.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <ActionButton
              label="Tope semanal"
              variant="outline"
              title="Tope semanal de correos de marketing"
              request={{
                api: 'store',
                method: 'PUT',
                path: '/backoffice/marketing/settings',
                body: { version: settings.version },
              }}
              fields={[
                {
                  name: 'weeklyCap',
                  label: 'Correos por cliente en 7 días',
                  kind: 'integer',
                  required: true,
                  min: 0,
                  max: 20,
                  defaultValue: settings.weeklyCap,
                  help: 'Al alcanzarlo, el paso de un flujo se posterga 24 h',
                },
              ]}
              success="Tope guardado"
            />
            <ActionButton
              label="Nuevo flujo"
              title="Nuevo flujo"
              description={
                options.templates.length === 0
                  ? 'Todavía no hay plantillas de marketing: crea una campaña primero (su plantilla sirve en los pasos).'
                  : 'Nace inactivo: actívalo al editarlo.'
              }
              request={{ api: 'store', path: '/backoffice/marketing/flows' }}
              fields={flowFields(options)}
              redirect="/tienda/marketing/flujos/{id}"
              success="Flujo creado"
            />
          </div>
        }
      />
      <LinkTabs label="Marketing" tabs={marketingTabs('flows', user.permissions)} />
      <RecordTable
        rows={flows}
        rowKey={(flow) => flow.id}
        empty="Todavía no hay flujos."
        columns={[
          {
            header: 'Flujo',
            cell: (flow) => (
              <div className="grid">
                <Link
                  href={`/tienda/marketing/flujos/${flow.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {flow.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{flow.code}</span>
              </div>
            ),
          },
          { header: 'Disparador', cell: (flow) => labelOf(TRIGGER, flow.trigger) },
          { header: 'Tema', cell: (flow) => labelOf(TOPIC, flow.topic) },
          { header: 'Pasos', align: 'right', cell: (flow) => flow.steps.length },
          {
            header: 'Inscritos',
            cell: (flow) =>
              `${flow.enrollments.active} en curso · ${flow.enrollments.completed} completos · ${flow.enrollments.exited} salieron`,
          },
          { header: 'Prioridad', align: 'right', cell: (flow) => flow.priority },
          { header: 'Estado', cell: (flow) => <StatusBadge map={ACTIVE} value={String(flow.isActive)} /> },
        ]}
      />
    </div>
  );
}

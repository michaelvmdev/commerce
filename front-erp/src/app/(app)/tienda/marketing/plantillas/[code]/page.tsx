import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CATEGORY,
  CONTENT_SOURCE,
  type TemplateDetail,
  templateVersionFields,
  variablesHelp,
} from '@/features/store/marketing/marketing';
import { formatDateTime } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Plantilla de correo' };

export default async function TemplatePage({ params }: { readonly params: Promise<{ code: string }> }) {
  await requirePermission('ecommerce:notifications.manage');
  const { code } = await params;
  const template = await loadOrNotFound(() =>
    apiFetch<TemplateDetail>('store', `/backoffice/notifications/templates/${encodeURIComponent(code)}`),
  );
  if (template === null) notFound();
  const path = `/backoffice/notifications/templates/${encodeURIComponent(template.code)}`;
  const content = template.current ?? template.builtin;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={template.name}
        description={template.description ?? template.code}
        back={{ href: '/tienda/marketing/plantillas', label: 'Plantillas' }}
        badge={<StatusBadge map={CATEGORY} value={template.category} />}
        actions={
          <div className="flex flex-wrap gap-2">
            <ActionButton
              label="Vista previa"
              variant="outline"
              request={{ api: 'store', path: `${path}/preview`, body: {} }}
              reveal={{
                field: 'text',
                title: 'Vista previa (texto)',
                description: 'Con el contenido vigente y las variables de ejemplo; no se envía.',
              }}
              success="Vista previa lista"
            />
            <ActionButton
              label="Nueva versión"
              title="Nueva versión"
              description="Es inmutable: para corregirla, se crea otra."
              request={{ api: 'store', path: `${path}/versions` }}
              fields={templateVersionFields(template)}
              success="Versión creada"
            />
            {template.activeVersionNumber !== null && template.builtin !== null && (
              <ActionButton
                label="Volver a la de fábrica"
                variant="outline"
                confirm={{
                  title: 'Usar el contenido de fábrica',
                  description: 'Las versiones propias se conservan.',
                }}
                request={{ api: 'store', path: `${path}/activate`, body: { versionNumber: null } }}
                success="Contenido de fábrica activo"
              />
            )}
            {!template.mandatory &&
              (template.isActive ? (
                <ActionButton
                  label="Dejar de enviar"
                  variant="destructive"
                  confirm={{
                    title: 'Desactivar esta comunicación',
                    description: 'Los envíos quedan como suprimidos hasta reactivarla.',
                  }}
                  request={{ api: 'store', path: `${path}/disable`, noBody: true }}
                  success="Comunicación desactivada"
                />
              ) : (
                <ActionButton
                  label="Volver a enviar"
                  request={{ api: 'store', path: `${path}/enable`, noBody: true }}
                  success="Comunicación activada"
                />
              ))}
          </div>
        }
      />
      <Section title="Contenido vigente">
        <DetailList
          columns={3}
          items={[
            [
              'Origen',
              <span key="o" className="flex items-center gap-1">
                <StatusBadge map={CONTENT_SOURCE} value={template.contentSource} />
                {template.activeVersionNumber !== null && `versión ${template.activeVersionNumber}`}
              </span>,
            ],
            ['Estado', template.isActive ? 'Se envía' : 'Desactivada'],
            ['Obligatoria', template.mandatory ? 'Sí (no se desactiva)' : 'No'],
            ['Variables', variablesHelp(template.requiredVariables)],
          ]}
        />
        {content && (
          <div className="mt-3 grid gap-1">
            <p className="text-sm font-medium">{content.subject}</p>
            <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
              {content.bodyText}
            </pre>
          </div>
        )}
      </Section>
      <Section title="Versiones">
        <RecordTable
          rows={template.versions}
          rowKey={(version) => version.id}
          empty="Sin versiones propias: usa el contenido de fábrica."
          columns={[
            { header: 'Versión', align: 'right', cell: (version) => version.versionNumber },
            { header: 'Asunto', cell: (version) => version.subject },
            { header: 'Creada', cell: (version) => formatDateTime(version.createdAt) },
            {
              header: '',
              cell: (version) =>
                version.versionNumber === template.activeVersionNumber ? (
                  <span className="text-xs text-emerald-700">Activa</span>
                ) : (
                  <ActionButton
                    label="Activar"
                    variant="outline"
                    size="sm"
                    request={{
                      api: 'store',
                      path: `${path}/activate`,
                      body: { versionNumber: version.versionNumber },
                    }}
                    success={`Versión ${version.versionNumber} activa`}
                  />
                ),
            },
          ]}
        />
      </Section>
    </div>
  );
}

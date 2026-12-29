import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import {
  LEGAL_TYPE,
  type LegalDocument,
  VERSION_STATE,
  legalDraftFields,
  legalVersionState,
} from '@/features/store/content/content';
import { formatDateTime } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Texto legal' };

export default async function LegalDocumentPage({ params }: { readonly params: Promise<{ code: string }> }) {
  const user = await requirePermission('ecommerce:content.write');
  const { code } = await params;
  const document = await loadOrNotFound(() =>
    apiFetch<LegalDocument>('store', `/backoffice/content/legal-documents/${encodeURIComponent(code)}`),
  );
  if (document === null) notFound();
  const canPublish = hasPermission(user.permissions, 'ecommerce:legal.publish');
  const states = legalVersionState(document.versions, new Date());
  const draft = document.versions.find((version) => version.publishedAt === null);
  const latest = document.versions.find((version) => version.publishedAt !== null);
  const base = `/backoffice/content/legal-documents/${encodeURIComponent(document.code)}/versions`;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={document.title}
        description={`${document.code} · las versiones publicadas no se editan: se publica otra.`}
        back={{ href: '/tienda/contenido', label: 'Textos legales' }}
        badge={<StatusBadge map={LEGAL_TYPE} value={document.type} />}
        actions={
          draft === undefined && (
            <ActionButton
              label="Nuevo borrador"
              title="Nuevo borrador"
              description={latest ? `Parte del texto de la versión ${latest.versionNumber}.` : undefined}
              request={{ api: 'store', path: base }}
              fields={legalDraftFields(undefined, latest)}
              success="Borrador creado"
            />
          )
        }
      />
      {document.versions.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Todavía no tiene versiones: crea un borrador y publícalo.
        </p>
      )}
      {document.versions.map((version) => (
        <Section
          key={version.id}
          title={`Versión ${version.versionNumber}`}
          description={
            version.publishedAt === null
              ? `Creada el ${formatDateTime(version.createdAt)}`
              : `Publicada el ${formatDateTime(version.publishedAt)}; rige desde ${formatDateTime(version.effectiveFrom)}`
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge map={VERSION_STATE} value={states.get(version.id) ?? 'past'} />
              {version.publishedAt === null && (
                <>
                  <ActionButton
                    label="Editar"
                    variant="outline"
                    size="sm"
                    title={`Editar el borrador ${version.versionNumber}`}
                    request={{ api: 'store', method: 'PATCH', path: `${base}/${version.id}` }}
                    fields={legalDraftFields(version)}
                    success="Borrador guardado"
                  />
                  {canPublish && (
                    <ActionButton
                      label="Publicar"
                      size="sm"
                      confirm={{
                        title: `Publicar la versión ${version.versionNumber}`,
                        description:
                          'Queda inmutable y, desde su vigencia, es la que aceptan los clientes. No se puede despublicar.',
                      }}
                      request={{ api: 'store', path: `${base}/${version.id}/publish`, noBody: true }}
                      success="Versión publicada"
                    />
                  )}
                  <ActionButton
                    label="Descartar"
                    variant="destructive"
                    size="sm"
                    confirm={{ title: 'Descartar el borrador', description: 'Se borra su texto.' }}
                    request={{ api: 'store', method: 'DELETE', path: `${base}/${version.id}`, noBody: true }}
                    success="Borrador descartado"
                  />
                </>
              )}
            </div>
          }
        >
          {version.summaryOfChanges && (
            <p className="mb-2 text-sm">
              <span className="font-medium">Cambios: </span>
              {version.summaryOfChanges}
            </p>
          )}
          <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
            {version.body}
          </pre>
        </Section>
      ))}
    </div>
  );
}

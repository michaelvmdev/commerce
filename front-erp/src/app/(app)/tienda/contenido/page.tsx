import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  LEGAL_TYPE,
  type LegalDocumentRow,
  type LegalVersionRef,
  NEW_LEGAL_FIELDS,
  contentTabs,
} from '@/features/store/content/content';
import { formatDateTime } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Contenido de la tienda' };

const version = (ref: LegalVersionRef | null, when = true) =>
  ref === null
    ? '—'
    : `Versión ${ref.versionNumber}${when ? ` desde ${formatDateTime(ref.effectiveFrom)}` : ''}`;

export default async function LegalDocumentsPage() {
  const user = await requirePermission('ecommerce:content.write');
  const documents = await apiFetch<LegalDocumentRow[]>('store', '/backoffice/content/legal-documents');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contenido de la tienda"
        description="Textos legales versionados: un borrador a la vez; al publicarse, la versión es inmutable y es la que cada cliente acepta."
        actions={
          hasPermission(user.permissions, 'ecommerce:legal.publish') && (
            <ActionButton
              label="Nuevo documento"
              title="Nuevo texto legal"
              description="Por ejemplo, los términos y condiciones de una promoción."
              request={{ api: 'store', path: '/backoffice/content/legal-documents' }}
              fields={NEW_LEGAL_FIELDS}
              redirect="/tienda/contenido/legales/{code}"
              success="Documento creado"
            />
          )
        }
      />
      <LinkTabs label="Contenido" tabs={contentTabs('legal')} />
      <RecordTable
        rows={documents}
        rowKey={(document) => document.code}
        empty="No hay textos legales."
        columns={[
          {
            header: 'Documento',
            cell: (document) => (
              <div className="grid">
                <Link
                  href={`/tienda/contenido/legales/${document.code}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {document.title}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{document.code}</span>
              </div>
            ),
          },
          { header: 'Tipo', cell: (document) => <StatusBadge map={LEGAL_TYPE} value={document.type} /> },
          {
            header: 'Vigente',
            cell: (document) =>
              document.current === null ? (
                <span className="text-destructive">Sin publicar</span>
              ) : (
                version(document.current)
              ),
          },
          { header: 'Programada', cell: (document) => version(document.scheduled) },
          { header: 'Borrador', cell: (document) => version(document.draft, false) },
        ]}
      />
    </div>
  );
}

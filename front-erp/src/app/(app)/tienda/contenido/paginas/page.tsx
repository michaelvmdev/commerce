import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  NEW_PAGE_FIELDS,
  PUBLICATION_STATUS,
  type PageRow,
  contentTabs,
} from '@/features/store/content/content';
import { formatDateTime } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Páginas de la tienda' };

export default async function StorePagesPage() {
  await requirePermission('ecommerce:content.write');
  const pages = await apiFetch<PageRow[]>('store', '/backoffice/content/pages');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contenido de la tienda"
        description="Páginas por bloques (texto, imagen y preguntas frecuentes), con publicación programada."
        actions={
          <ActionButton
            label="Nueva página"
            title="Nueva página"
            request={{ api: 'store', path: '/backoffice/content/pages' }}
            fields={NEW_PAGE_FIELDS}
            redirect="/tienda/contenido/paginas/{id}"
            success="Página creada"
          />
        }
      />
      <LinkTabs label="Contenido" tabs={contentTabs('pages')} />
      <RecordTable
        rows={pages}
        rowKey={(page) => page.id}
        empty="Todavía no hay páginas."
        columns={[
          {
            header: 'Página',
            cell: (page) => (
              <div className="grid">
                <Link
                  href={`/tienda/contenido/paginas/${page.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {page.title}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">/{page.slug}</span>
              </div>
            ),
          },
          { header: 'Estado', cell: (page) => <StatusBadge map={PUBLICATION_STATUS} value={page.status} /> },
          {
            header: 'Programación',
            cell: (page) =>
              page.publishAt === null && page.unpublishAt === null
                ? '—'
                : `${page.publishAt ? formatDateTime(page.publishAt) : '…'} – ${page.unpublishAt ? formatDateTime(page.unpublishAt) : '…'}`,
          },
          { header: 'Actualizada', cell: (page) => formatDateTime(page.updatedAt) },
        ]}
      />
    </div>
  );
}

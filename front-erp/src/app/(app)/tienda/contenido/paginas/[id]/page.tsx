import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { PUBLICATION_STATUS, type StorePage, pageFields } from '@/features/store/content/content';
import { formatDateTime } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Página de la tienda' };

export default async function StorePageDetail({ params }: { readonly params: Promise<{ id: string }> }) {
  await requirePermission('ecommerce:content.write');
  const { id } = await params;
  const page = await loadOrNotFound(() => apiFetch<StorePage>('store', `/backoffice/content/pages/${id}`));
  if (page === null) notFound();
  const path = `/backoffice/content/pages/${page.id}`;
  const versioned = { version: page.version };

  return (
    <div className="grid gap-4">
      <PageHeader
        title={page.title}
        description={`/${page.slug}`}
        back={{ href: '/tienda/contenido/paginas', label: 'Páginas' }}
        badge={<StatusBadge map={PUBLICATION_STATUS} value={page.status} />}
        actions={
          <div className="flex flex-wrap gap-2">
            <ActionButton
              label="Editar"
              variant="outline"
              title={`Editar ${page.title}`}
              request={{ api: 'store', method: 'PATCH', path, body: versioned }}
              fields={pageFields(page)}
              success="Página guardada"
            />
            {page.status !== 'published' && (
              <ActionButton
                label="Publicar"
                request={{ api: 'store', path: `${path}/publish`, body: versioned }}
                success="Página publicada"
              />
            )}
            {page.status === 'published' && (
              <ActionButton
                label="Ocultar"
                variant="outline"
                confirm={{
                  title: 'Ocultar la página',
                  description: 'Deja de verse en la tienda hasta publicarla otra vez.',
                }}
                request={{ api: 'store', path: `${path}/hide`, body: versioned }}
                success="Página oculta"
              />
            )}
          </div>
        }
      />
      <Section title="Publicación">
        <DetailList
          columns={3}
          items={[
            ['Título SEO', page.seoTitle ?? `${page.title} (el título)`],
            ['Descripción SEO', page.seoDescription ?? '—'],
            ['Primera publicación', formatDateTime(page.publishedAt)],
            ['Publicar desde', formatDateTime(page.publishAt)],
            ['Retirar el', formatDateTime(page.unpublishAt)],
            ['Actualizada', formatDateTime(page.updatedAt)],
          ]}
        />
      </Section>
      <Section
        title="Bloques"
        description={page.blocks.length === 0 ? 'Sin bloques: no se puede publicar.' : undefined}
      >
        <ol className="grid gap-3">
          {page.blocks.map((block, index) => (
            <li key={index} className="rounded-md border p-3 text-sm">
              {block.type === 'text' && <pre className="font-sans whitespace-pre-wrap">{block.markdown}</pre>}
              {block.type === 'image' && (
                <div className="grid gap-1">
                  <span className="font-medium">Imagen: {block.alt}</span>
                  <span className="font-mono text-xs break-all text-muted-foreground">{block.url}</span>
                  {block.caption && <span>{block.caption}</span>}
                </div>
              )}
              {block.type === 'faq' && (
                <dl className="grid gap-2">
                  {block.items.map((item, itemIndex) => (
                    <div key={itemIndex}>
                      <dt className="font-medium">{item.question}</dt>
                      <dd className="text-muted-foreground">{item.answer}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

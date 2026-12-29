import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  BANNER_STATUS,
  type Banner,
  IMAGE_UPLOAD_FIELDS,
  bannerFields,
  contentTabs,
} from '@/features/store/content/content';
import { formatDateTime } from '@/lib/format';
import { storeMediaUrl } from '@/lib/media';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Banners de la tienda' };

export default async function BannersPage() {
  await requirePermission('ecommerce:content.write');
  const banners = await apiFetch<Banner[]>('store', '/backoffice/content/banners');
  const sorted = [...banners].sort(
    (a, b) => a.placement.localeCompare(b.placement) || a.sortOrder - b.sortOrder,
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contenido de la tienda"
        description="Banners por ubicación y orden; nacen en borrador y se ven publicados dentro de su vigencia."
        actions={
          <div className="flex flex-wrap gap-2">
            <ActionButton
              label="Subir imagen"
              variant="outline"
              title="Subir una imagen"
              description="Devuelve la dirección para usarla en un banner o en un bloque de página."
              request={{ api: 'store', path: '/backoffice/content/images' }}
              fields={IMAGE_UPLOAD_FIELDS}
              reveal={{
                field: 'url',
                title: 'Imagen subida',
                description: 'Copia la dirección y pégala en el banner o en el bloque de imagen.',
              }}
              success="Imagen subida"
            />
            <ActionButton
              label="Nuevo banner"
              title="Nuevo banner"
              request={{ api: 'store', path: '/backoffice/content/banners' }}
              fields={bannerFields()}
              success="Banner creado"
            />
          </div>
        }
      />
      <LinkTabs label="Contenido" tabs={contentTabs('banners')} />
      <RecordTable
        rows={sorted}
        rowKey={(banner) => banner.id}
        empty="Todavía no hay banners."
        columns={[
          {
            header: 'Banner',
            cell: (banner) => (
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- imagen de la tienda por el BFF */}
                <img
                  src={storeMediaUrl(banner.imageUrl)}
                  alt={banner.altText}
                  className="h-10 w-16 rounded object-cover"
                />
                <div className="grid">
                  <span className="font-medium">{banner.title ?? banner.altText}</span>
                  <span className="text-xs text-muted-foreground">{banner.linkUrl ?? 'Sin enlace'}</span>
                </div>
              </div>
            ),
          },
          {
            header: 'Ubicación',
            cell: (banner) => <span className="font-mono text-xs">{banner.placement}</span>,
          },
          { header: 'Orden', align: 'right', cell: (banner) => banner.sortOrder },
          {
            header: 'Vigencia',
            cell: (banner) =>
              banner.startsAt === null && banner.endsAt === null
                ? 'Siempre'
                : `${banner.startsAt ? formatDateTime(banner.startsAt) : '…'} – ${banner.endsAt ? formatDateTime(banner.endsAt) : '…'}`,
          },
          { header: 'Estado', cell: (banner) => <StatusBadge map={BANNER_STATUS} value={banner.status} /> },
          {
            header: '',
            cell: (banner) => {
              const path = `/backoffice/content/banners/${banner.id}`;
              return (
                <div className="flex flex-wrap gap-1">
                  <ActionButton
                    label="Editar"
                    variant="outline"
                    size="sm"
                    title="Editar el banner"
                    request={{ api: 'store', method: 'PUT', path }}
                    fields={bannerFields(banner)}
                    success="Banner guardado"
                  />
                  {banner.status === 'published' ? (
                    <ActionButton
                      label="Ocultar"
                      variant="outline"
                      size="sm"
                      request={{ api: 'store', path: `${path}/hide`, noBody: true }}
                      success="Banner oculto"
                    />
                  ) : (
                    <ActionButton
                      label="Publicar"
                      size="sm"
                      request={{ api: 'store', path: `${path}/publish`, noBody: true }}
                      success="Banner publicado"
                    />
                  )}
                  <ActionButton
                    label="Borrar"
                    variant="destructive"
                    size="sm"
                    confirm={{ title: 'Borrar el banner', description: 'No se puede deshacer.' }}
                    request={{ api: 'store', method: 'DELETE', path, noBody: true }}
                    success="Banner borrado"
                  />
                </div>
              );
            },
          },
        ]}
      />
    </div>
  );
}

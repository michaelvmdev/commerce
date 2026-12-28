import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert, AlertDescription, AlertTitle } from '@commerce/ui/components/alert';
import { Badge } from '@commerce/ui/components/badge';
import { ActionButton } from '@/components/action/action-button';
import type { FieldSpec } from '@/components/action/fields';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { optionLabel } from '@/features/products/products';
import {
  ERP_STATUS,
  type ListingDetail,
  PUBLICATION,
  REQUIREMENTS,
  type StoreBrand,
  type StoreCategory,
  categoryOptions,
} from '@/features/store/catalog/catalog';
import { formatDateTime, formatMoney } from '@/lib/format';
import { storeMediaUrl } from '@/lib/media';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Ficha de la tienda' };

function listingFields(listing: ListingDetail, brands: readonly StoreBrand[]): FieldSpec[] {
  return [
    {
      name: 'title',
      label: 'Título',
      required: true,
      maxLength: 150,
      wide: true,
      defaultValue: listing.title,
    },
    {
      name: 'slug',
      label: 'Slug (URL)',
      maxLength: 160,
      help: 'Si cambia, la URL anterior redirige con 301.',
      defaultValue: listing.slug,
    },
    { name: 'subtitle', label: 'Subtítulo', maxLength: 200, emptyAs: 'null', defaultValue: listing.subtitle },
    {
      name: 'description',
      label: 'Descripción',
      kind: 'textarea',
      emptyAs: 'null',
      defaultValue: listing.description,
    },
    {
      name: 'brandId',
      label: 'Marca',
      kind: 'select',
      emptyAs: 'null',
      options: brands.map((brand) => ({ value: brand.id, label: brand.name })),
      defaultValue: listing.brand?.id ?? null,
    },
    { name: 'tags', label: 'Etiquetas', kind: 'list', defaultValue: [...listing.tags] },
    { name: 'seoTitle', label: 'Título SEO', maxLength: 70, emptyAs: 'null', defaultValue: listing.seoTitle },
    {
      name: 'seoDescription',
      label: 'Descripción SEO',
      kind: 'textarea',
      maxLength: 160,
      emptyAs: 'null',
      defaultValue: listing.seoDescription,
    },
    {
      name: 'warrantyMonths',
      label: 'Garantía (meses)',
      kind: 'integer',
      min: 0,
      emptyAs: 'null',
      defaultValue: listing.warrantyMonths,
    },
    {
      name: 'warrantyTerms',
      label: 'Condiciones de la garantía',
      kind: 'textarea',
      emptyAs: 'null',
      defaultValue: listing.warrantyTerms,
    },
  ];
}

export default async function StoreListingPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission(['ecommerce:catalog.write', 'ecommerce:catalog.publish']);
  const { id } = await params;
  const listing = await loadOrNotFound(() =>
    apiFetch<ListingDetail>('store', `/backoffice/catalog/products/${encodeURIComponent(id)}`),
  );
  if (listing === null) notFound();
  const canWrite = hasPermission(user.permissions, 'ecommerce:catalog.write');
  const canPublish = hasPermission(user.permissions, 'ecommerce:catalog.publish');
  const [categories, brands] = canWrite
    ? await Promise.all([
        apiFetch<StoreCategory[]>('store', '/backoffice/catalog/categories'),
        apiFetch<StoreBrand[]>('store', '/backoffice/catalog/brands'),
      ])
    : [[], []];
  const path = `/backoffice/catalog/products/${listing.id}`;
  const version = { version: listing.version };
  const media = [...listing.media].sort((a, b) => a.position - b.position);
  const variantOptions = listing.variants.map((variant) => ({
    value: variant.id,
    label: [variant.sku, optionLabel(variant.optionValues)].filter(Boolean).join(' · '),
  }));
  const reorder = (from: number, to: number) => {
    const ids = media.map((item) => item.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved as string);
    return ids;
  };

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/tienda/catalogo', label: 'Catálogo de la tienda' }}
        title={listing.title}
        badge={
          <>
            <StatusBadge map={PUBLICATION} value={listing.publicationStatus} />
            {listing.erpStatus !== 'active' && <StatusBadge map={ERP_STATUS} value={listing.erpStatus} />}
          </>
        }
        description={`/${listing.slug}${listing.publishedAt ? ` · publicado el ${formatDateTime(listing.publishedAt)}` : ''}`}
        actions={
          <>
            {hasPermission(user.permissions, 'erp:products.read') && (
              <Link href={`/productos/${listing.id}`} className="self-center text-sm underline">
                Producto en el ERP
              </Link>
            )}
            {canWrite && (
              <ActionButton
                label="Editar ficha"
                variant="outline"
                title="Editar la ficha"
                request={{ api: 'store', method: 'PATCH', path, body: version }}
                fields={listingFields(listing, brands)}
                success="Ficha actualizada"
              />
            )}
            {canWrite && (
              <ActionButton
                label="Categorías"
                variant="outline"
                title="Categorías de la ficha"
                request={{ api: 'store', method: 'PUT', path: `${path}/categories`, body: version }}
                fields={[
                  {
                    name: 'primaryCategoryId',
                    label: 'Categoría principal',
                    kind: 'select',
                    emptyAs: 'null',
                    options: categoryOptions(categories),
                    defaultValue: listing.primaryCategory?.id ?? null,
                  },
                  {
                    name: 'secondaryCategoryIds',
                    label: 'Otras categorías',
                    kind: 'multiselect',
                    options: categoryOptions(categories),
                    defaultValue: listing.secondaryCategories.map((category) => category.id),
                  },
                ]}
                success="Categorías actualizadas"
              />
            )}
            {canPublish && listing.publicationStatus !== 'published' && (
              <ActionButton
                label="Publicar"
                disabled={listing.missingRequirements.length > 0}
                request={{ api: 'store', path: `${path}/publish`, body: version }}
                confirm={{ title: '¿Publicar la ficha?', description: 'Quedará visible en la tienda.' }}
                success="Ficha publicada"
              />
            )}
            {canPublish && listing.publicationStatus === 'published' && (
              <ActionButton
                label="Ocultar"
                variant="destructive"
                request={{ api: 'store', path: `${path}/hide`, body: version }}
                confirm={{
                  title: '¿Ocultar la ficha?',
                  description: 'Deja de verse en la tienda; los carritos con el producto lo pierden.',
                }}
                success="Ficha oculta"
              />
            )}
          </>
        }
      />
      {listing.missingRequirements.length > 0 && listing.publicationStatus !== 'published' && (
        <Alert variant="warning">
          <AlertTitle>Para publicar falta</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {listing.missingRequirements.map((requirement) => (
                <li key={requirement}>{REQUIREMENTS[requirement] ?? requirement}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <Section title="Ficha">
        <DetailList
          items={[
            ['Subtítulo', listing.subtitle],
            ['Marca', listing.brand?.name],
            ['Categoría principal', listing.primaryCategory?.name],
            ['Otras categorías', listing.secondaryCategories.map((category) => category.name).join(', ')],
            ['Etiquetas', listing.tags.join(', ')],
            [
              'Garantía',
              listing.warrantyMonths === null
                ? null
                : `${listing.warrantyMonths} ${listing.warrantyMonths === 1 ? 'mes' : 'meses'}`,
            ],
            ['Título SEO', listing.seoTitle],
            ['Descripción SEO', listing.seoDescription],
            ['Actualizada', formatDateTime(listing.updatedAt)],
          ]}
        />
        <DetailList
          columns={1}
          items={[
            ['Descripción', listing.description],
            ['Condiciones de la garantía', listing.warrantyTerms],
          ]}
        />
      </Section>
      <Section
        title={`Imágenes (${media.length})`}
        description="La primera es la principal. JPEG, PNG, WebP, AVIF o GIF de hasta 10 MB."
        actions={
          canWrite && (
            <ActionButton
              label="Subir imagen"
              request={{ api: 'store', path: `${path}/media`, body: version }}
              fields={[
                {
                  name: 'file',
                  label: 'Imagen',
                  kind: 'file',
                  required: true,
                  accept: 'image/*',
                  wide: true,
                },
                { name: 'altText', label: 'Texto alternativo', required: true, maxLength: 200, wide: true },
                {
                  name: 'variantId',
                  label: 'Solo para la variante',
                  kind: 'select',
                  options: variantOptions,
                },
              ]}
              success="Imagen agregada"
            />
          )
        }
      >
        {media.length === 0 ? (
          <p className="text-sm text-muted-foreground">Todavía no hay imágenes.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {media.map((item, index) => (
              <li key={item.id} className="grid gap-2 rounded-md border p-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- imagen del backend vía BFF */}
                <img
                  src={storeMediaUrl(item.url)}
                  alt={item.altText}
                  className="aspect-square w-full rounded object-cover"
                />
                <p className="line-clamp-2 text-xs">{item.altText}</p>
                <div className="flex flex-wrap items-center gap-1">
                  {index === 0 && <Badge>Principal</Badge>}
                  {item.variantId && (
                    <Badge variant="outline">
                      {variantOptions.find((option) => option.value === item.variantId)?.label ?? 'Variante'}
                    </Badge>
                  )}
                </div>
                {canWrite && (
                  <div className="flex flex-wrap gap-1">
                    {index > 0 && (
                      <ActionButton
                        label="←"
                        variant="ghost"
                        request={{
                          api: 'store',
                          method: 'PUT',
                          path: `${path}/media/order`,
                          body: { ...version, mediaIds: reorder(index, index - 1) },
                        }}
                        success="Orden actualizado"
                      />
                    )}
                    {index < media.length - 1 && (
                      <ActionButton
                        label="→"
                        variant="ghost"
                        request={{
                          api: 'store',
                          method: 'PUT',
                          path: `${path}/media/order`,
                          body: { ...version, mediaIds: reorder(index, index + 1) },
                        }}
                        success="Orden actualizado"
                      />
                    )}
                    <ActionButton
                      label="Editar"
                      variant="ghost"
                      title="Editar imagen"
                      request={{
                        api: 'store',
                        method: 'PATCH',
                        path: `${path}/media/${item.id}`,
                        body: version,
                      }}
                      fields={[
                        {
                          name: 'altText',
                          label: 'Texto alternativo',
                          required: true,
                          maxLength: 200,
                          wide: true,
                          defaultValue: item.altText,
                        },
                        {
                          name: 'variantId',
                          label: 'Solo para la variante',
                          kind: 'select',
                          emptyAs: 'null',
                          options: variantOptions,
                          defaultValue: item.variantId,
                        },
                      ]}
                      success="Imagen actualizada"
                    />
                    <ActionButton
                      label="Quitar"
                      variant="ghost"
                      destructive
                      request={{
                        api: 'store',
                        method: 'DELETE',
                        path: `${path}/media/${item.id}?version=${listing.version}`,
                        noBody: true,
                      }}
                      confirm={{ title: '¿Quitar la imagen?', description: 'Se borra de la ficha.' }}
                      success="Imagen quitada"
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Variantes" description="Precio y estado vienen del ERP.">
        <RecordTable
          rows={listing.variants}
          rowKey={(variant) => variant.id}
          columns={[
            { header: 'SKU', cell: (variant) => <span className="font-mono text-xs">{variant.sku}</span> },
            {
              header: 'Variante',
              cell: (variant) =>
                [variant.title, optionLabel(variant.optionValues)].filter(Boolean).join(' · ') || '—',
            },
            {
              header: 'Precio',
              align: 'right',
              cell: (variant) =>
                variant.price ? formatMoney(variant.price.priceCents, variant.price.currency) : 'Sin precio',
            },
            {
              header: 'Estado',
              cell: (variant) => (
                <div className="flex flex-wrap gap-1">
                  <StatusBadge map={ERP_STATUS} value={variant.erpStatus} />
                  {!variant.isSellable && <Badge variant="outline">No vendible</Badge>}
                </div>
              ),
            },
          ]}
        />
      </Section>
    </div>
  );
}

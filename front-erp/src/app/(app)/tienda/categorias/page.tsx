import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import type { FieldSpec } from '@/components/action/fields';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CATEGORY_STATUS,
  type StoreBrand,
  type StoreCategory,
  categoryOptions,
} from '@/features/store/catalog/catalog';
import { optionsOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Categorías de la tienda' };

function categoryFields(category?: StoreCategory): FieldSpec[] {
  return [
    { name: 'name', label: 'Nombre', required: true, maxLength: 80, defaultValue: category?.name ?? null },
    { name: 'sortOrder', label: 'Orden', kind: 'integer', min: 0, defaultValue: category?.sortOrder ?? null },
    {
      name: 'description',
      label: 'Descripción',
      kind: 'textarea',
      emptyAs: category ? 'null' : 'omit',
      defaultValue: category?.description ?? null,
    },
    {
      name: 'seoTitle',
      label: 'Título SEO',
      maxLength: 70,
      emptyAs: category ? 'null' : 'omit',
      defaultValue: category?.seoTitle ?? null,
    },
    {
      name: 'seoDescription',
      label: 'Descripción SEO',
      kind: 'textarea',
      maxLength: 160,
      emptyAs: category ? 'null' : 'omit',
      defaultValue: category?.seoDescription ?? null,
    },
  ];
}

export default async function StoreTaxonomyPage() {
  await requirePermission('ecommerce:catalog.write');
  const [categories, brands] = await Promise.all([
    apiFetch<StoreCategory[]>('store', '/backoffice/catalog/categories'),
    apiFetch<StoreBrand[]>('store', '/backoffice/catalog/brands'),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/tienda/catalogo', label: 'Catálogo de la tienda' }}
        title="Categorías y marcas de la tienda"
        description="Navegación pública: una ficha necesita una categoría principal publicada para publicarse."
      />
      <Section
        title="Categorías"
        actions={
          <ActionButton
            label="Nueva categoría"
            request={{ api: 'store', path: '/backoffice/catalog/categories' }}
            fields={[
              ...categoryFields(),
              { name: 'slug', label: 'Slug', maxLength: 80, help: 'Vacío: se genera del nombre.' },
              { name: 'parentId', label: 'Dentro de', kind: 'select', options: categoryOptions(categories) },
            ]}
            success="Categoría creada"
          />
        }
      >
        <RecordTable
          rows={categories}
          rowKey={(row) => row.id}
          empty="Sin categorías."
          columns={[
            {
              header: 'Categoría',
              cell: (row) => (
                <span style={{ paddingLeft: `${row.depth * 1.25}rem` }} className="inline-block">
                  {row.name}
                </span>
              ),
            },
            {
              header: 'Ruta',
              cell: (row) => <span className="text-xs text-muted-foreground">/{row.slug}</span>,
            },
            { header: 'Orden', align: 'right', cell: (row) => row.sortOrder },
            { header: 'Estado', cell: (row) => <StatusBadge map={CATEGORY_STATUS} value={row.status} /> },
            {
              header: '',
              align: 'right',
              cell: (row) => (
                <ActionButton
                  label="Editar"
                  variant="ghost"
                  title={`Editar ${row.name}`}
                  request={{
                    api: 'store',
                    method: 'PATCH',
                    path: `/backoffice/catalog/categories/${row.id}`,
                  }}
                  fields={[
                    ...categoryFields(row),
                    {
                      name: 'status',
                      label: 'Estado',
                      kind: 'select',
                      required: true,
                      options: optionsOf(CATEGORY_STATUS),
                      defaultValue: row.status,
                    },
                  ]}
                  success="Categoría actualizada"
                />
              ),
            },
          ]}
        />
      </Section>
      <Section
        title="Marcas"
        actions={
          <ActionButton
            label="Nueva marca"
            request={{ api: 'store', path: '/backoffice/catalog/brands' }}
            fields={[
              { name: 'name', label: 'Nombre', required: true, maxLength: 80 },
              { name: 'slug', label: 'Slug', maxLength: 80, help: 'Vacío: se genera del nombre.' },
            ]}
            success="Marca creada"
          />
        }
      >
        <RecordTable
          rows={brands}
          rowKey={(row) => row.id}
          empty="Sin marcas."
          columns={[
            { header: 'Marca', cell: (row) => row.name },
            {
              header: 'Slug',
              cell: (row) => <span className="text-xs text-muted-foreground">/{row.slug}</span>,
            },
          ]}
        />
      </Section>
    </div>
  );
}

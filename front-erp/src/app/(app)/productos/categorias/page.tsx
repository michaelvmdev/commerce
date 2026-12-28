import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { type Reference, referenceOptions } from '@/features/products/forms';
import type { BrandResponseDto, CategoryResponseDto } from '@/generated/erp/model';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Categorías y marcas' };

const ACTIVE = { true: ['Activa', 'success'], false: ['Inactiva', 'outline'] } as const;

export default async function ErpTaxonomyPage() {
  const user = await requirePermission('erp:products.read');
  const canWrite = hasPermission(user.permissions, 'erp:products.write');
  const [categories, brands] = await Promise.all([
    apiFetch<CategoryResponseDto[]>('erp', '/product-categories'),
    apiFetch<BrandResponseDto[]>('erp', '/brands'),
  ]);
  const names = new Map(categories.map((category) => [category.id, category.name]));

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/productos', label: 'Productos' }}
        title="Categorías y marcas del ERP"
        description="Clasifican el maestro y los reportes. La tienda tiene sus propias categorías para navegar."
      />
      <Section
        title="Categorías"
        actions={
          canWrite && (
            <ActionButton
              label="Nueva categoría"
              request={{ api: 'erp', path: '/product-categories' }}
              fields={[
                { name: 'code', label: 'Código', required: true, maxLength: 40, placeholder: 'ROPA-HOMBRE' },
                { name: 'name', label: 'Nombre', required: true, maxLength: 120 },
                {
                  name: 'parentId',
                  label: 'Categoría padre',
                  kind: 'select',
                  options: referenceOptions(categories as Reference[]),
                },
              ]}
              success="Categoría creada"
            />
          )
        }
      >
        <RecordTable
          rows={categories}
          rowKey={(row) => row.id}
          empty="Sin categorías."
          columns={[
            { header: 'Código', cell: (row) => <span className="font-mono text-xs">{row.code}</span> },
            { header: 'Nombre', cell: (row) => row.name },
            { header: 'Padre', cell: (row) => (row.parentId ? (names.get(row.parentId) ?? '—') : '—') },
            { header: 'Estado', cell: (row) => <StatusBadge map={ACTIVE} value={String(row.isActive)} /> },
          ]}
        />
      </Section>
      <Section
        title="Marcas"
        actions={
          canWrite && (
            <ActionButton
              label="Nueva marca"
              request={{ api: 'erp', path: '/brands' }}
              fields={[{ name: 'name', label: 'Nombre', required: true, maxLength: 120 }]}
              success="Marca creada"
            />
          )
        }
      >
        <RecordTable
          rows={brands}
          rowKey={(row) => row.id}
          empty="Sin marcas."
          columns={[
            { header: 'Nombre', cell: (row) => row.name },
            { header: 'Estado', cell: (row) => <StatusBadge map={ACTIVE} value={String(row.isActive)} /> },
          ]}
        />
      </Section>
    </div>
  );
}

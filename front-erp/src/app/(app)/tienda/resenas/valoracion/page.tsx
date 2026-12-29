import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import {
  type RatingSettings,
  aftersalesTabs,
  ratingSettingsFields,
} from '@/features/store/aftersales/aftersales';
import type { StoreCategory } from '@/features/store/catalog/catalog';
import { categoryOptions } from '@/features/store/catalog/catalog';
import { formatDateTime } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Valoración de productos' };

export default async function RatingSettingsPage() {
  const user = await requirePermission('ecommerce:reviews.moderate');
  const [overview, categories] = await Promise.all([
    apiFetch<RatingSettings>('store', '/backoffice/reviews/rating-settings'),
    hasPermission(user.permissions, 'ecommerce:catalog.write')
      ? loadOr(() => apiFetch<StoreCategory[]>('store', '/backoffice/catalog/categories'), [])
      : [],
  ]);
  const names = new Map(categoryOptions(categories).map((option) => [option.value, option.label]));
  const global = overview.settings.find((row) => row.scope === 'global');
  const configured = new Set(overview.settings.map((row) => row.scope));
  const free = categoryOptions(categories).filter((option) => !configured.has(option.value));
  const scopeName = (scope: string) => (scope === 'global' ? 'Toda la tienda' : (names.get(scope) ?? scope));

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Postventa"
        description="La valoración de cada producto es un promedio bayesiano: (C·m + suma de estrellas) / (C + reseñas). Así, pocas reseñas no la llevan a los extremos."
        actions={
          <div className="flex flex-wrap gap-2">
            {free.length > 0 && (
              <ActionButton
                label="Parámetros de una categoría"
                variant="outline"
                title="Parámetros de una categoría"
                request={{
                  api: 'store',
                  method: 'PUT',
                  path: '/backoffice/reviews/rating-settings/{scope}',
                  pathFields: ['scope'],
                }}
                fields={[
                  { name: 'scope', label: 'Categoría', kind: 'select', required: true, options: free },
                  ...ratingSettingsFields(global, overview.suggested),
                ]}
                success="Parámetros guardados"
              />
            )}
            <ActionButton
              label="Recalcular todo"
              variant="outline"
              request={{ api: 'store', path: '/backoffice/reviews/ratings/recompute', noBody: true }}
              success="Valoraciones recalculadas"
            />
          </div>
        }
      />
      <LinkTabs label="Postventa" tabs={aftersalesTabs('rating', user.permissions)} />
      <RecordTable
        rows={
          global
            ? overview.settings
            : [
                { scope: 'global', meanRating: NaN, confidenceWeight: NaN, updatedAt: '' },
                ...overview.settings,
              ]
        }
        rowKey={(row) => row.scope}
        empty="Sin parámetros."
        columns={[
          { header: 'Alcance', cell: (row) => scopeName(row.scope) },
          {
            header: 'm',
            align: 'right',
            cell: (row) => (Number.isNaN(row.meanRating) ? 'Sin fijar' : row.meanRating),
          },
          {
            header: 'C',
            align: 'right',
            cell: (row) => (Number.isNaN(row.confidenceWeight) ? '—' : row.confidenceWeight),
          },
          { header: 'Actualizado', cell: (row) => (row.updatedAt ? formatDateTime(row.updatedAt) : '—') },
          {
            header: '',
            cell: (row) => (
              <div className="flex gap-1">
                <ActionButton
                  label="Editar"
                  variant="outline"
                  size="sm"
                  title={`Parámetros: ${scopeName(row.scope)}`}
                  description="Al guardar se recalculan todas las valoraciones."
                  request={{
                    api: 'store',
                    method: 'PUT',
                    path: `/backoffice/reviews/rating-settings/${row.scope}`,
                  }}
                  fields={ratingSettingsFields(
                    Number.isNaN(row.meanRating) ? undefined : row,
                    overview.suggested,
                  )}
                  success="Parámetros guardados"
                />
                {row.scope !== 'global' && (
                  <ActionButton
                    label="Quitar"
                    variant="outline"
                    size="sm"
                    confirm={{
                      title: 'Quitar los parámetros',
                      description: 'La categoría vuelve a usar los globales.',
                    }}
                    request={{
                      api: 'store',
                      method: 'DELETE',
                      path: `/backoffice/reviews/rating-settings/${row.scope}`,
                      noBody: true,
                    }}
                    success="Parámetros quitados"
                  />
                )}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

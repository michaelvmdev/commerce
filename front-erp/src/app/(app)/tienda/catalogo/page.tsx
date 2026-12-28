import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@commerce/ui/components/button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ERP_STATUS,
  type ListingSummary,
  PUBLICATION,
  type StoreCategory,
  categoryOptions,
} from '@/features/store/catalog/catalog';
import { formatDateTime } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { storeMediaUrl } from '@/lib/media';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Catálogo de la tienda' };

const PAGE_SIZE = 25;

export default async function StoreCatalogPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission(['ecommerce:catalog.write', 'ecommerce:catalog.publish']);
  const query = listQuery('/tienda/catalogo', await searchParams, ['text', 'status', 'categoryId']);
  const { values } = query;
  const [result, categories] = await Promise.all([
    apiFetch<Page<ListingSummary>>(
      'store',
      withQuery('/backoffice/catalog/products', {
        text: values.text,
        status: oneOf(values.status, Object.keys(PUBLICATION)),
        categoryId: values.categoryId,
        page: query.page,
        pageSize: PAGE_SIZE,
      }),
    ),
    apiFetch<StoreCategory[]>('store', '/backoffice/catalog/categories'),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Catálogo de la tienda"
        description="Fichas de los productos del ERP: textos, imágenes, SEO, categorías y publicación."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/tienda/categorias">Categorías y marcas</Link>
          </Button>
        }
      />
      <QueryForm
        path="/tienda/catalogo"
        fields={[
          { name: 'text', label: 'Buscar', placeholder: 'Título o SKU' },
          { name: 'categoryId', label: 'Categoría', type: 'select', options: categoryOptions(categories) },
        ]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Publicación"
        options={optionsOf(PUBLICATION)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay fichas con estos filtros. Los productos llegan del ERP al crearlos."
        columns={[
          {
            header: '',
            className: 'w-14',
            cell: (row) =>
              row.mainImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- miniatura del backend vía BFF, sin optimizar
                <img src={storeMediaUrl(row.mainImageUrl)} alt="" className="size-10 rounded object-cover" />
              ) : (
                <div className="size-10 rounded bg-muted" />
              ),
          },
          {
            header: 'Producto',
            cell: (row) => (
              <div className="grid">
                <Link
                  href={`/tienda/catalogo/${row.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {row.title}
                </Link>
                <span className="text-xs text-muted-foreground">/{row.slug}</span>
              </div>
            ),
          },
          { header: 'Variantes', align: 'right', cell: (row) => row.variantCount },
          {
            header: 'Estado',
            cell: (row) => (
              <div className="flex flex-wrap gap-1">
                <StatusBadge map={PUBLICATION} value={row.publicationStatus} />
                {row.erpStatus !== 'active' && <StatusBadge map={ERP_STATUS} value={row.erpStatus} />}
              </div>
            ),
          },
          { header: 'Actualizado', cell: (row) => formatDateTime(row.updatedAt) },
        ]}
      />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}

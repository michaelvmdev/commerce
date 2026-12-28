import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader } from '@/components/page-header';
import { type Reference, newProductFields } from '@/features/products/forms';
import { notFound } from 'next/navigation';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Pagination } from '@/components/pagination';
import { PRODUCT_STATUS_LABELS } from '@/features/products/products';
import { ProductsTable } from '@/features/products/products-table';
import type { ProductPageResponseDto } from '@/generated/erp/model';
import { hasPermission } from '@/lib/permissions';
import { type SearchParams, hrefWith, oneOf, pageParam, param } from '@/lib/search-params';
import { apiFetch, currentUser, withQuery } from '@/lib/server/backend';

export const metadata: Metadata = { title: 'Productos' };

const PAGE_SIZE = 25;
const STATUSES = ['active', 'inactive', 'archived'] as const;

export default async function ProductsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await currentUser();
  if (!hasPermission(user.permissions, 'erp:products.read')) notFound();
  const params = await searchParams;
  const q = param(params, 'q')?.slice(0, 100);
  const status = oneOf(param(params, 'status'), STATUSES);
  const page = pageParam(params);
  const canWrite = hasPermission(user.permissions, 'erp:products.write');
  const [result, categories, brands] = await Promise.all([
    apiFetch<ProductPageResponseDto>('erp', withQuery('/products', { q, status, page, pageSize: PAGE_SIZE })),
    canWrite ? apiFetch<Reference[]>('erp', '/product-categories') : Promise.resolve([]),
    canWrite ? apiFetch<Reference[]>('erp', '/brands') : Promise.resolve([]),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Productos"
        description="Maestro del ERP: SKU, variantes y precio de lista con IGV."
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/productos/categorias">Categorías y marcas</Link>
            </Button>
            {canWrite && (
              <ActionButton
                label="Nuevo producto"
                description="Se crea activo; el precio se fija después en cada variante."
                request={{ api: 'erp', path: '/products' }}
                fields={newProductFields(categories, brands)}
                success="Producto creado"
                redirect="/productos/{id}"
              />
            )}
          </>
        }
      />
      <form className="flex flex-wrap gap-2" role="search">
        <Input name="q" defaultValue={q} placeholder="Nombre, SKU o código de barras" className="max-w-xs" />
        <select
          name="status"
          defaultValue={status ?? ''}
          aria-label="Estado"
          className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
        >
          <option value="">Todos los estados</option>
          {STATUSES.map((item) => (
            <option key={item} value={item}>
              {PRODUCT_STATUS_LABELS[item]}
            </option>
          ))}
        </select>
        <Button type="submit" variant="secondary">
          Buscar
        </Button>
      </form>
      <ProductsTable items={result.items} />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(next) => hrefWith('/productos', { q, status, page: next })}
      />
    </div>
  );
}

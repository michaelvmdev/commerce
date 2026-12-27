import type { Metadata } from 'next';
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
  const result = await apiFetch<ProductPageResponseDto>(
    'erp',
    withQuery('/products', { q, status, page, pageSize: PAGE_SIZE }),
  );

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Productos</h1>
        <p className="text-muted-foreground">Maestro del ERP: SKU, variantes y precio de lista con IGV.</p>
      </div>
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

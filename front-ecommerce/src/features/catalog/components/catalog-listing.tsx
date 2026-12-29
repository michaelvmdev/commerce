import { SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { Pagination } from '@/components/pagination';
import { type CatalogFilters, SORT_LABELS, filtersHref } from '../query';
import { STORE_SORTS, type SearchResult } from '../types';
import { CatalogFiltersForm } from './catalog-filters';
import { ProductGrid } from './product-card';
import { SortSelect } from './sort-select';

export function CatalogListing({
  path,
  filters,
  result,
}: {
  readonly path: string;
  readonly filters: CatalogFilters;
  readonly result: SearchResult;
}) {
  const sorts = STORE_SORTS.filter((sort) => sort !== 'relevance' || filters.q !== undefined);
  const hrefs = Object.fromEntries(sorts.map((sort) => [sort, filtersHref(path, filters, { sort })]));
  const form = <CatalogFiltersForm path={path} filters={filters} facets={result.facets} />;
  return (
    <div className="grid gap-6 lg:grid-cols-[15rem_1fr]">
      <aside className="hidden lg:block" aria-label="Filtros">
        {form}
      </aside>
      <section aria-label="Productos" className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {result.total === 1 ? '1 producto' : `${result.total} productos`}
          </p>
          <div className="flex items-center gap-2">
            <details className="relative lg:hidden">
              <summary className="flex h-9 cursor-pointer list-none items-center gap-2 rounded-md border px-3 text-sm">
                <SlidersHorizontal className="size-4" aria-hidden /> Filtros
              </summary>
              <div className="absolute right-0 z-30 mt-2 w-72 rounded-md border bg-popover p-4 shadow-lg">
                {form}
              </div>
            </details>
            <SortSelect
              value={result.sort}
              options={sorts.map((sort) => ({ value: sort, label: SORT_LABELS[sort] }))}
              hrefs={hrefs}
            />
          </div>
        </div>
        {result.items.length === 0 ? (
          <div className="rounded-lg border border-dashed p-10 text-center">
            <p className="font-medium">No encontramos productos con estos criterios.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Prueba con otras palabras o quita algún filtro.
            </p>
            <Link href="/productos" className="mt-4 inline-block text-sm font-medium underline">
              Ver todos los productos
            </Link>
          </div>
        ) : (
          <ProductGrid products={result.items} />
        )}
        <Pagination
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          hrefFor={(page) => filtersHref(path, filters, { page })}
        />
      </section>
    </div>
  );
}

import Link from 'next/link';
import { formatMoney } from '@/lib/format';
import { type CatalogFilters, filtersHref, hasFilters } from '../query';
import { type SearchFacets } from '../types';

/** Filtros como formulario GET: funcionan sin JavaScript y dejan una URL que se puede compartir. */
export function CatalogFiltersForm({
  path,
  filters,
  facets,
}: {
  readonly path: string;
  readonly filters: CatalogFilters;
  readonly facets: SearchFacets;
}) {
  const brands = facets.brands.filter((brand) => brand.count > 0 || filters.brands.includes(brand.slug));
  return (
    <form action={path} method="get" className="space-y-6 text-sm">
      {filters.q !== undefined && <input type="hidden" name="q" value={filters.q} />}
      {filters.sort !== undefined && <input type="hidden" name="orden" value={filters.sort} />}

      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold">Disponibilidad</legend>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="stock" value="1" defaultChecked={filters.inStock} className="size-4" />
          Con stock <span className="text-muted-foreground">({facets.inStockCount})</span>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="oferta" value="1" defaultChecked={filters.onSale} className="size-4" />
          En oferta <span className="text-muted-foreground">({facets.onSaleCount})</span>
        </label>
      </fieldset>

      {brands.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="mb-2 font-semibold">Marca</legend>
          {brands.map((brand) => (
            <label key={brand.slug} className="flex items-center gap-2">
              <input
                type="checkbox"
                name="marca"
                value={brand.slug}
                defaultChecked={filters.brands.includes(brand.slug)}
                className="size-4"
              />
              {brand.name} <span className="text-muted-foreground">({brand.count})</span>
            </label>
          ))}
        </fieldset>
      )}

      <fieldset>
        <legend className="mb-2 font-semibold">Precio (S/)</legend>
        {facets.price !== null && (
          <p className="mb-2 text-xs text-muted-foreground">
            De {formatMoney(facets.price.minCents)} a {formatMoney(facets.price.maxCents)}
          </p>
        )}
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="precio-min">
            Precio mínimo en soles
          </label>
          <input
            id="precio-min"
            name="min"
            inputMode="decimal"
            placeholder="Mín."
            defaultValue={filters.min}
            className="h-9 w-full rounded-md border bg-background px-2"
          />
          <span aria-hidden>–</span>
          <label className="sr-only" htmlFor="precio-max">
            Precio máximo en soles
          </label>
          <input
            id="precio-max"
            name="max"
            inputMode="decimal"
            placeholder="Máx."
            defaultValue={filters.max}
            className="h-9 w-full rounded-md border bg-background px-2"
          />
        </div>
      </fieldset>

      <div className="flex gap-2">
        <button
          type="submit"
          className="h-9 flex-1 rounded-md bg-primary px-3 font-medium text-primary-foreground"
        >
          Aplicar
        </button>
        {hasFilters(filters) && (
          <Link
            href={filtersHref(path, filters, {
              brands: [],
              min: undefined,
              max: undefined,
              inStock: false,
              onSale: false,
            })}
            className="flex h-9 items-center rounded-md border px-3"
          >
            Limpiar
          </Link>
        )}
      </div>
    </form>
  );
}

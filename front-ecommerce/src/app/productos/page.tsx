import type { Metadata } from 'next';
import Link from 'next/link';
import { storeCategories, searchProducts } from '@/features/catalog/catalog';
import { Breadcrumbs } from '@/features/catalog/components/breadcrumbs';
import { CatalogListing } from '@/features/catalog/components/catalog-listing';
import { parseCatalogFilters } from '@/features/catalog/query';
import { categoryTree } from '@/features/catalog/presentation';
import { type SearchParams } from '@/lib/search-params';

type Props = { readonly searchParams: Promise<SearchParams> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const filters = parseCatalogFilters(await searchParams);
  if (filters.q !== undefined) {
    // Los resultados de búsqueda no se indexan (contenido duplicado y sin fin).
    return { title: `Resultados para «${filters.q}»`, robots: { index: false, follow: true } };
  }
  return { title: 'Productos', alternates: { canonical: '/productos' } };
}

export default async function ProductsPage({ searchParams }: Props) {
  const filters = parseCatalogFilters(await searchParams);
  const [result, categories] = await Promise.all([searchProducts(filters), storeCategories()]);
  const roots = categoryTree(categories);
  return (
    <>
      <Breadcrumbs items={[{ name: filters.q === undefined ? 'Productos' : 'Búsqueda' }]} />
      <h1 className="mb-2 text-2xl font-semibold">
        {filters.q === undefined ? 'Todos los productos' : `Resultados para «${filters.q}»`}
      </h1>
      {roots.length > 0 && (
        <nav aria-label="Categorías" className="mb-6 flex flex-wrap gap-2">
          {roots.map((category) => (
            <Link
              key={category.id}
              href={`/categorias/${category.slug}`}
              className="rounded-full border px-3 py-1 text-sm hover:bg-accent"
            >
              {category.name}
            </Link>
          ))}
        </nav>
      )}
      <CatalogListing path="/productos" filters={filters} result={result} />
    </>
  );
}
